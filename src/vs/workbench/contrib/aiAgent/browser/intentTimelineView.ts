/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { CodeWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { barRuns, chainText, entryText, finalEvalLines, firstGoalText, IIntentEntry, IIntentItem, IIntentStepEntry, IIntentTimeline, intentWords, itemConclusion, itemMadeText, itemProgress, itemStateText, itemTitleText, orderLine, overallProgress, producedNothing, reasonCounts, stepChain, stepVerdict, timelineText, triedLines } from '../common/intentPlan.js';
import { DrawBudget, drawKeyed, IKeyedPart } from './liveDraw.js';
import { deliveryText, itemShortfall } from '../common/deliveryState.js';
import { appendWithStepLinks, IStepLinks } from './stepLinks.js';
import './media/intentTimeline.css';

/*
 * UI-188 (ANYAG-0916): how the AI worked on the request, shared by Agent Central (above the answer) and the AI Agent
 * card (its run view): "I understood you want:" with the items (circle: not started, spinner: working, check: answered,
 * filled check: done with evidence, error: could not finish), the order and why, then per item its steps as
 * "why -> verdict", each step folded with its full tool call and result (its Copy copies all of it), the changes of
 * approach (also CI-247: an item set aside for later and the return to it) and the "already covered" lines. The head's Copy copies the whole timeline with every step in full.
 *
 * UI-190 (ANYAG-0923): the overall progress ("1 of 3 items done" with a small bar) and how many calls were sent back
 * for missing parts; each item lane shows its steps' checks (a bar of one segment per step); each step is its chain:
 * "Step N" and the Reason, then Expected / Action / Result / Check / Progress / Decision as labelled lines (the Decision
 * last and in bold, a fix links to the step that does it), the wrong mark ("Wrong - fixed in step 7" / "not fixed") or
 * the fix it does ("Fixing step 3: why it was wrong"). Parts filled in by code say "(auto)"; parts the AI did not give
 * are in the warning colour. The raw call stays folded under the step. At the end, the final check.
 *
 * UI-190 tree (user's layout): the items in their number order, each a collapsible node (chevron, status icon, title,
 * "done 2nd" when the order differs) holding a collapsible "Steps (N)" group (each step collapsible: one line Reason ->
 * Result with its check icon; open: the 7 parts and, one level deeper, the raw tool call) and the item's Conclusion (its
 * part of the final answer, from the [eval] block, else from its evidence, marked auto). The final check is the last
 * node. Text buttons: Conclusions only / Expand all / Collapse all. Open / closed is kept per answer while the view is
 * open (`open`: the nodes toggled away from their default); default: items and conclusions open, steps closed.
 *
 * UI-208 (ANYAG-1026): "All steps": every step in number order in one list instead of the tree, with one Copy for all of
 * them; a step number in a text goes to that step, in the view that is shown.
 */

export interface IIntentTimelineViewOptions {
	/** The full text of step entry `index` (its tool call: parameters and result), undefined when there is none. */
	stepText(index: number): string | undefined;
	write(text: string): Promise<void> | void;
	/**
	 * The nodes the user toggled away from their default (kept when the view is drawn again): a step entry index, or a
	 * node key from {@link treeKey} (items, step groups, raw calls, conclusions, the final check).
	 */
	readonly open: Set<number>;
	/** The run is still going on (the item worked on shows a spinner). */
	readonly running?: boolean;
}

function icon(i: ThemeIcon, cls?: string, spin = false): HTMLElement {
	const el = $('span' + ThemeIcon.asCSSSelector(i), { 'aria-hidden': 'true' });
	if (cls) {
		el.classList.add(cls);
	}
	if (spin) {
		el.classList.add('codicon-modifier-spin');
	}
	return el;
}

function itemIcon(t: IIntentTimeline, it: IIntentItem, running: boolean): HTMLElement {
	switch (it.state) {
		case 'done': return icon(Codicon.passFilled, 'intent-ok');
		case 'answered': return icon(Codicon.check, 'intent-ok');
		case 'failed': return icon(Codicon.error, 'intent-bad');
		case 'aside': return icon(Codicon.clock, 'intent-part');
		case 'unchecked': return icon(Codicon.question, 'intent-part');
		case 'active': return running && !t.ended ? icon(Codicon.loading, 'intent-run', true) : icon(Codicon.circleLargeOutline);
		default: return icon(Codicon.circleLargeOutline, t.ended ? 'intent-bad' : 'intent-muted');
	}
}

function entryIcon(e: IIntentEntry, running: boolean): HTMLElement {
	if (e.k === 'step' && e.wrong) {
		return e.wrong.fixedIn !== undefined ? icon(Codicon.wrench, 'intent-part') : icon(Codicon.warning, 'intent-bad');
	}
	if (e.k === 'replan') {
		return e.capped ? icon(Codicon.error, 'intent-bad') : icon(e.split ? Codicon.listTree : e.remind ? Codicon.edit : e.aside ? Codicon.clock : e.note === 'circle' || e.note === 'failure' ? Codicon.search : e.note === 'again' ? Codicon.history : e.note === 'kept' ? Codicon.save : e.note === 'wentBack' ? Codicon.discard : e.back === 'return' ? Codicon.discard : Codicon.sync, 'intent-part');
	}
	if (e.k === 'done') {
		return icon(Codicon.passFilled, 'intent-ok');
	}
	if (stepVerdict(e) === 'met') {
		// CI-249: it met its own expectation but produced nothing: not a green check
		return icon(Codicon.check, producedNothing(e) ? 'intent-muted' : 'intent-ok');
	}
	if (stepVerdict(e) === 'partly') {
		return icon(Codicon.dash, 'intent-part');
	}
	if (stepVerdict(e) === 'not') {
		return icon(Codicon.close, 'intent-bad');
	}
	switch (e.state) {
		case 'running': return running ? icon(Codicon.loading, 'intent-run', true) : icon(Codicon.circleLargeOutline, 'intent-muted');
		case 'failed': return icon(Codicon.error, 'intent-bad');
		case 'blocked': return icon(Codicon.circleSlash, 'intent-muted');
		// ran; the model has not judged its result yet
		default: return icon(Codicon.circleSmallFilled, 'intent-muted');
	}
}

function copyButton(tooltip: string, text: () => string, o: Pick<IIntentTimelineViewOptions, 'write'>): HTMLButtonElement {
	const btn = copyIconButton('intent-copy', tooltip);
	btn.onmousedown = e => e.stopPropagation();
	btn.onclick = async e => {
		e.preventDefault();
		e.stopPropagation();
		let ok = true;
		try {
			await o.write(text());
		} catch {
			ok = false;
		}
		showCopied(btn, ok);
	};
	return btn;
}

/** The whole timeline with every step's full call and result (the head's Copy). */
export function intentTimelineCopyText(t: IIntentTimeline, stepText: (index: number) => string | undefined): string {
	const steps: string[] = [];
	t.entries.forEach((e, i) => {
		if (e.k === 'step') {
			const full = stepText(i);
			const head = e.no !== undefined ? intentWords().stepNo(e.no) : entryText(t, e);
			// allow-any-unicode-next-line
			steps.push(`--- Item ${e.item} · ${head} ---\n${e.no !== undefined ? `${chainText(t, e).join('\n')}\n\n` : ''}${full ?? e.tool}`);
		}
	});
	return steps.length ? `${timelineText(t)}\n\n${steps.join('\n\n')}` : timelineText(t);
}

/** UI-208: every step in order with its full call and result (the Copy of "All steps"). */
export function allStepsCopyText(t: IIntentTimeline, stepText: (index: number) => string | undefined): string {
	const open = t.ended ? deliveryText(t) : undefined;
	return [...t.entries.flatMap((e, i) => e.k !== 'step' ? [] : [
		`--- ${e.no !== undefined ? intentWords().stepNo(e.no) : entryText(t, e)} (item ${e.item}) ---\n${e.no !== undefined ? `${chainText(t, e).join('\n')}\n\n` : ''}${stepText(i) || e.tool}`
	]), ...(open ? [open] : [])].join('\n\n');
}

/** UI-190: a small bar of segments (`cls` per segment: intent-seg-ok / -part / -bad / -muted). */
function segmentBar(parent: HTMLElement, segments: readonly string[], label: string): void {
	// UI-207: many steps are one fixed-width strip (runs of equal checks as one block) so the bar never spills over its text
	const { dense, runs } = barRuns(segments);
	const bar = append(parent, $(`span.intent-bar${dense ? '.intent-bar-dense' : ''}`, { role: 'img', 'aria-label': label, title: label, 'data-segments': String(segments.length) }));
	for (const { cls, n } of runs) {
		const seg = append(bar, $(`span.intent-seg.${cls}`));
		if (dense) {
			seg.style.flexGrow = String(n);
			seg.dataset.n = String(n);
		}
	}
}

function stepSegment(e: IIntentStepEntry): string {
	if (e.wrong && e.wrong.fixedIn === undefined) {
		return 'intent-seg-bad';
	}
	return stepVerdict(e) === 'met' ? (producedNothing(e) ? 'intent-seg-muted' : 'intent-seg-ok') : stepVerdict(e) === 'partly' ? 'intent-seg-part' : stepVerdict(e) === 'not' || e.state === 'failed' ? 'intent-seg-bad' : 'intent-seg-muted';
}

/** UI-190: the key of a tree node in `open` (step entries use their index, below these ranges). */
export const treeKey = {
	raw: (index: number) => 1_000_000 + index,
	steps: (item: number) => 2_000_000 + item,
	item: (item: number) => 3_000_000 + item,
	conclusion: (item: number) => 4_000_000 + item,
	final: 5_000_000,
	/** UI-208: "All steps" is shown instead of the tree. */
	flat: 6_000_000
} as const;

/** UI-190: the chain lines of a step (all 7 parts, then the wrong / fixing marks). */
function renderChain(host: HTMLElement, t: IIntentTimeline, e: IIntentStepEntry, links: IStepLinks, skip: readonly string[] = []): void {
	const lines = stepChain(t, e).filter(l => !skip.includes(l.part));
	if (!lines.length) {
		return;
	}
	const colon = ': ';
	const box = append(host, $('div.intent-chain'));
	for (const l of lines) {
		const row = append(box, $(`div.intent-chain-line.intent-chain-${l.part}`, { 'data-part': l.part, ...(l.kind ? { 'data-kind': l.kind } : {}), ...(l.link !== undefined ? { 'data-link': String(l.link) } : {}) }));
		if (l.part === 'wrong' || l.part === 'fixing') {
			append(row, icon(l.part === 'fixing' ? Codicon.wrench : l.kind === 'fixed' ? Codicon.wrench : Codicon.warning, l.kind === 'wrong' ? 'intent-bad' : 'intent-part'));
		}
		appendWithStepLinks(append(row, $('span.intent-chain-label')), l.part === 'wrong' || l.part === 'fixing' ? `${l.label}${l.text ? colon : ''}` : l.label, links);
		appendWithStepLinks(append(row, $('span.intent-chain-text')), l.text, links);
	}
}

/** A small text button (the fold button look). */
function textButton(label: string, onClick: () => void): HTMLButtonElement {
	const btn = $<HTMLButtonElement>('button.intent-tree-btn', { type: 'button' });
	btn.textContent = label;
	btn.onmousedown = e => e.stopPropagation();
	btn.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		onClick();
	};
	return btn;
}

/** CI-248: from this entry on, the closed steps get their inner lines when they are opened (a long run stays small). */
export const LAZY_FROM = 100;

/** CI-248: rows one drawing makes at most; the rest follows in the next frames. */
const ROWS_PER_DRAW = 60;

const COLON = ': ';

interface ITreeNode {
	readonly d: HTMLDetailsElement;
	/** Makes what is only made when the node is open. */
	readonly fill?: () => void;
}

/** The default open state of a node. */
function openByDefault(key: number, running: boolean): boolean {
	return key < treeKey.steps(0) ? false : key < treeKey.item(0) ? running : true;
}

function chevron(host: HTMLElement): HTMLElement {
	return append(host, icon(Codicon.chevronRight, 'intent-chevron'));
}

function setAttr(el: HTMLElement, name: string, value: string | undefined): void {
	if (value === undefined) {
		el.removeAttribute(name);
	} else if (el.getAttribute(name) !== value) {
		el.setAttribute(name, value);
	}
}

/** The rows of a list that are drawn now: all of an open list; of a closed one the first {@link LAZY_FROM} and those already there. */
export function rowsToDraw(rows: readonly IKeyedPart[], open: boolean, list: HTMLElement): readonly IKeyedPart[] {
	return open ? rows : rows.slice(0, Math.max(LAZY_FROM, list.childElementCount));
}

/** A part with nothing to update: a new element when `sig` changes. */
function still(key: string, sig: unknown, create: () => HTMLElement): IKeyedPart {
	return { key, sig: JSON.stringify(sig), create };
}

interface IRowEntry<T extends IIntentEntry = IIntentEntry> {
	readonly e: T;
	readonly index: number;
}

/**
 * CI-248: the timeline drawn into one parent, kept while it goes on: drawing it again makes only the new and changed
 * steps. The elements hold `this` and their own step only (never the lists of one drawing).
 */
class TimelineDrawing {
	private readonly root: HTMLElement;
	private t!: IIntentTimeline;
	private o!: IIntentTimelineViewOptions;
	private running = false;
	/** The collapsible nodes by their key in `o.open`. */
	private readonly nodes = new Map<number, ITreeNode>();
	/** Opened raw calls whose full text was not there yet. */
	private readonly waiting = new Map<number, () => void>();
	/** The nodes must be set as `o.open` says (another set, another default, or a button of the head). */
	private applyOpen = false;
	private drawing = false;
	private frame: { readonly win: CodeWindow; readonly id: number } | undefined;

	// what one drawing looks up once
	private budget = new DrawBudget();
	private byNo = new Map<number, IIntentStepEntry>();
	private ofItem = new Map<number, IRowEntry[]>();
	private lastStep = -1;
	/** The highest step number so far. */
	private lastNo = 0;

	/** UI-208: the step to go to: its row may need some frames until it is drawn. */
	private target: { readonly index: number; readonly key: number; tries: number } | undefined;
	private readonly links: IStepLinks = { has: no => no >= 1 && no <= this.lastNo, go: no => { this.goTo(no); } };

	private readonly writer = { write: (text: string) => this.o.write(text) };

	constructor(private readonly parent: HTMLElement) {
		clearNode(parent);
		this.root = append(parent, $('.intent-timeline'));
	}

	/** Whether this drawing is still what the parent shows. */
	get alive(): boolean {
		return this.root.parentElement === this.parent;
	}

	/** Drops the rows still to be drawn. */
	stop(): void {
		if (this.frame) {
			this.frame.win.cancelAnimationFrame(this.frame.id);
			this.frame = undefined;
		}
	}

	/** Draws what an opened node needs (in the next frame when a drawing is going on). */
	private drawAgain(): void {
		if (this.drawing) {
			this.budget.more = true;
		} else {
			this.draw(this.t, this.o);
		}
	}

	draw(t: IIntentTimeline, o: IIntentTimelineViewOptions): void {
		this.stop();
		this.drawing = true;
		const running = !!o.running && !t.ended;
		if (this.o && (this.o.open !== o.open || this.running !== running)) {
			this.applyOpen = true;
		}
		this.t = t;
		this.o = o;
		this.running = running;
		this.budget = new DrawBudget(this.parent.isConnected ? ROWS_PER_DRAW : undefined);
		this.lookUp();
		setAttr(this.root, 'data-items', String(t.items.length));
		setAttr(this.root, 'data-ended', String(!!t.ended));
		drawKeyed(this.root, this.parts());
		if (this.applyOpen) {
			this.openAsAsked();
		}
		for (const fill of [...this.waiting.values()]) {
			fill();
		}
		this.reachTarget();
		this.byNo = new Map();
		this.ofItem = new Map();
		this.drawing = false;
		if (this.budget.more) {
			const win = getWindow(this.parent);
			this.frame = {
				win, id: win.requestAnimationFrame(() => {
					this.frame = undefined;
					if (this.parent.isConnected && this.alive) {
						this.draw(this.t, this.o);
					}
				})
			};
		}
	}

	private lookUp(): void {
		this.lastStep = -1;
		this.lastNo = 0;
		this.t.entries.forEach((e, index) => {
			if (e.k === 'step') {
				this.lastStep = Math.max(this.lastStep, e.step);
				this.lastNo = Math.max(this.lastNo, e.no ?? 0);
				if (e.no !== undefined && !this.byNo.has(e.no)) {
					this.byNo.set(e.no, e);
				}
			}
			const list = this.ofItem.get(e.item);
			if (list) {
				list.push({ e, index });
			} else {
				this.ofItem.set(e.item, [{ e, index }]);
			}
		});
	}

	// --- open and closed nodes

	private isOpen(key: number): boolean {
		return openByDefault(key, this.running) !== this.o.open.has(key);
	}

	private remember(key: number, open: boolean): void {
		if (this.applyOpen) {
			return; // `o.open` says how the nodes will be, not the nodes
		}
		if (open !== openByDefault(key, this.running)) {
			this.o.open.add(key);
		} else {
			this.o.open.delete(key);
		}
	}

	/** The nodes `keys` are made again: what the user opened or closed in the old ones stays. */
	private forget(...keys: number[]): void {
		for (const key of keys) {
			const old = this.nodes.get(key);
			if (old) {
				this.remember(key, old.d.open);
				this.nodes.delete(key);
				this.waiting.delete(key);
			}
		}
	}

	/** A collapsible node: open = its default unless the user toggled it (`key` in `o.open`). */
	private node(cls: string, key: number, attrs: Record<string, string> = {}, fill?: () => void): HTMLDetailsElement {
		const d = $<HTMLDetailsElement>(`details.${cls}`, attrs);
		d.open = this.isOpen(key);
		this.nodes.set(key, { d, ...(fill ? { fill } : {}) });
		d.addEventListener('toggle', () => {
			if (this.nodes.get(key)?.d === d) {
				this.remember(key, d.open);
				if (d.open) {
					fill?.();
				}
			}
		});
		return d;
	}

	/** Sets every node as `o.open` says; one that must be filled for it counts for the budget. */
	private openAsAsked(): void {
		let left = false;
		for (const [key, n] of this.nodes) {
			const want = this.isOpen(key);
			if (n.d.open === want) {
				continue;
			}
			if (want && n.fill && !this.budget.take()) {
				left = true;
				continue;
			}
			n.d.open = want;
			if (want) {
				n.fill?.();
			}
		}
		this.applyOpen = left;
	}

	private setAll(want: (kind: 'item' | 'steps' | 'step' | 'conclusion' | 'final') => boolean): void {
		const open = this.o.open;
		open.clear();
		const set = (key: number, value: boolean) => { if (value !== openByDefault(key, this.running)) { open.add(key); } };
		for (const it of this.t.items) {
			set(treeKey.item(it.n), want('item'));
			set(treeKey.steps(it.n), want('steps'));
			set(treeKey.conclusion(it.n), want('conclusion'));
		}
		this.t.entries.forEach((e, index) => {
			if (e.k === 'step') {
				set(index, want('step'));
			}
		});
		set(treeKey.final, want('final'));
		this.applyOpen = true;
		this.draw(this.t, this.o);
	}

	/** UI-208: every step in one list. */
	private showAllSteps(): void {
		this.o.open.add(treeKey.flat);
		this.applyOpen = true;
		this.draw(this.t, this.o);
	}

	private get flat(): boolean {
		return this.o.open.has(treeKey.flat);
	}

	// --- going to a step (UI-208)

	/** Opens step `no` in the view that is shown and makes it visible. */
	goTo(no: number): boolean {
		const index = this.t.entries.findIndex(e => e.k === 'step' && e.no === no);
		if (index < 0 || !this.parent.isConnected) {
			return false;
		}
		const open = (key: number) => {
			if (openByDefault(key, this.running)) {
				this.o.open.delete(key);
			} else {
				this.o.open.add(key);
			}
		};
		const e = this.t.entries[index];
		let key = index;
		if (!this.flat) {
			open(treeKey.item(e.item));
			open(treeKey.steps(e.item));
			const group = this.groupOf(index);
			if (group !== undefined) {
				open(group);
				key = treeKey.raw(index);
			}
		}
		open(key);
		this.target = { index, key, tries: 0 };
		this.applyOpen = true;
		this.draw(this.t, this.o);
		return true;
	}

	/** The first step of the group that step `index` is shown in, if it is in one of more than one step. */
	private groupOf(index: number): number | undefined {
		const e = this.t.entries[index];
		if (e.k !== 'step' || e.group === undefined) {
			return undefined;
		}
		const list = this.t.entries.map((x, i) => ({ x, i })).filter(({ x }) => x.item === e.item);
		const same = (at: number) => { const x = list[at]?.x; return x?.k === 'step' && x.group === e.group; };
		const at = list.findIndex(({ i }) => i === index);
		let first = at;
		while (same(first - 1)) {
			first--;
		}
		return first < at || same(at + 1) ? list[first].i : undefined;
	}

	private reachTarget(): void {
		const target = this.target;
		if (!target) {
			return;
		}
		const d = this.nodes.get(target.key)?.d;
		if (!d?.isConnected || !d.open || this.applyOpen) {
			// its row (or a list around it) comes with the next frames
			if (target.tries++ < 300) {
				this.budget.more = true;
			} else {
				this.target = undefined;
			}
			return;
		}
		this.target = undefined;
		for (let el = d.parentElement; el; el = el.parentElement) {
			if (el.tagName === 'DETAILS') {
				(el as HTMLDetailsElement).open = true;
			}
		}
		const head = d.firstElementChild;
		if (isHTMLElement(head)) {
			head.scrollIntoView({ block: 'center' });
			head.focus({ preventScroll: true });
		}
		d.classList.add('intent-target');
		setTimeout(() => d.classList.remove('intent-target'), 2000);
	}

	// --- the parts

	private parts(): IKeyedPart[] {
		const { t } = this;
		const w = intentWords();
		const chained = this.byNo.size > 0;
		const parts: IKeyedPart[] = [
			still('head', '', () => {
				const head = $('.intent-head');
				append(head, icon(Codicon.checklist));
				append(head, $('span.intent-head-text')).textContent = w.understood;
				append(head, copyButton('Copy how the AI worked (every step in full)', () => intentTimelineCopyText(this.t, i => this.o.stepText(i)), this.writer));
				return head;
			}),
			{
				key: 'tools', sig: '', create: () => {
					const tools = $('.intent-tree-tools');
					append(tools, textButton(w.conclusionsOnly, () => this.setAll(k => k === 'item' || k === 'conclusion' || k === 'final'))).dataset.action = 'conclusions';
					append(tools, textButton(w.expandAll, () => this.setAll(() => true))).dataset.action = 'expand';
					append(tools, textButton(w.collapseAll, () => this.setAll(() => false))).dataset.action = 'collapse';
					append(tools, textButton(w.allSteps, () => this.showAllSteps())).dataset.action = 'all';
					return tools;
				},
				update: tools => {
					if (isHTMLElement(tools.lastElementChild)) {
						setAttr(tools.lastElementChild, 'aria-pressed', String(this.flat));
					}
				}
			}
		];
		const order = orderLine(t);
		if (order) {
			parts.push(still('order', order, () => $('.intent-order', undefined, order)));
		}
		if (chained) {
			// UI-190: the overall progress: items done of all items
			const overall = overallProgress(t);
			const segments = t.items.map(it => {
				const f = t.final?.items.find(i => i.n === it.n)?.check;
				if (f) {
					return f === 'met' ? 'intent-seg-ok' : f === 'partly' ? 'intent-seg-part' : 'intent-seg-bad';
				}
				return it.state === 'done' || it.state === 'answered' ? 'intent-seg-ok' : it.state === 'failed' ? 'intent-seg-bad' : it.state === 'active' ? 'intent-seg-part' : 'intent-seg-muted';
			});
			parts.push(still('overall', [segments, overall.text], () => {
				const row = $('.intent-overall');
				segmentBar(row, segments, overall.text);
				append(row, $('span.intent-overall-text')).textContent = overall.text;
				return row;
			}));
		}
		if (t.gate?.rejected) {
			parts.push(this.note('gate', '.intent-gate', () => icon(Codicon.warning, 'intent-part'), w.gateLine(t.gate)));
		}
		// UI-196: the Standard level's compact timeline: no reason counts, no Check / Progress lanes, no auto conclusions
		if (chained && !t.light) {
			// UI-190: how many steps gave their own reason, said "same as above", or were filled in
			const rc = reasonCounts(t);
			parts.push(this.note('counts', '.intent-reason-counts', undefined, rc.text, { 'data-own': String(rc.own), 'data-same': String(rc.same), 'data-auto': String(rc.auto) }));
		}
		if (t.planNote) {
			parts.push(this.note('plan', '', () => icon(Codicon.info), t.planNote));
		}
		if (this.flat) {
			// CI-252: what the work review left open, after the last step (the tree shows it at the items)
			const open = t.ended ? deliveryText(t) : undefined;
			return [...parts, this.flatList(), ...(open ? [this.note('review', '.intent-review-open', () => icon(Codicon.question, 'intent-part'), open)] : [])];
		}
		const fin = finalEvalLines(t);
		parts.push({
			key: 'tree', sig: '', create: () => $('.intent-tree'),
			update: tree => drawKeyed(tree, [...[...t.items].sort((a, b) => a.n - b.n).map(it => this.itemNode(it)), ...(fin.length ? [this.finalNode(fin)] : [])])
		});
		return parts;
	}

	/** UI-208: every step in number order, whatever its item, and one Copy for all of them. */
	private flatList(): IKeyedPart {
		const steps = this.t.entries.map((e, index) => ({ e, index })).filter((x): x is IRowEntry<IIntentStepEntry> => x.e.k === 'step');
		return {
			key: 'flat', sig: '', create: () => $('.intent-tree.intent-flat'),
			update: host => drawKeyed(host, [
				{
					key: 'head', sig: '', create: () => {
						const head = $('.intent-flat-head');
						append(head, $('span.intent-steps-title'));
						append(head, copyButton('Copy all steps (every call and result in full)', () => allStepsCopyText(this.t, i => this.o.stepText(i)), this.writer)).classList.add('intent-copy-all');
						return head;
					},
					update: head => {
						const title = head.firstElementChild;
						const text = intentWords().stepsNode(steps.length);
						if (title && title.textContent !== text) {
							title.textContent = text;
						}
					}
				},
				{ key: 'rows', sig: '', create: () => $('.intent-flat-rows'), update: rows => drawKeyed(rows, steps.map(x => this.stepRow(x.e, x.index)), this.budget) }
			])
		};
	}

	private note(key: string, cls: string, i: (() => HTMLElement) | undefined, text: string, attrs: Record<string, string> = {}): IKeyedPart {
		return still(key, [text, attrs], () => {
			const el = $(`.intent-note${cls}`, attrs);
			if (i) {
				append(el, i());
				append(el, $('span.intent-entry-text')).textContent = text;
			} else {
				el.textContent = text;
			}
			return el;
		});
	}

	private itemNode(it: IIntentItem): IKeyedPart {
		const key = treeKey.item(it.n);
		return {
			key: `i${it.n}`, sig: '',
			create: () => { this.forget(key); return this.node('intent-node.intent-group.intent-item', key, { 'data-item': String(it.n) }); },
			update: el => {
				setAttr(el, 'data-state', it.state);
				drawKeyed(el, [this.itemHead(it), { key: 'body', sig: '', create: () => $('.intent-node-body'), update: body => drawKeyed(body, this.itemBody(it)) }]);
			}
		};
	}

	private itemHead(it: IIntentItem): IKeyedPart {
		const { t, running } = this;
		const w = intentWords();
		const k = t.order.indexOf(it.n);
		const place = t.items.length > 1 && k >= 0 && t.order.join() !== [...t.order].sort((a, b) => a - b).join() ? w.runOrder(k + 1) : '';
		const state = ` (${itemStateText(t, it)})`;
		return still('head', [itemTitleText(it), it.state, state, place, running, !!t.ended], () => {
			const ih = $('summary.intent-node-head.intent-group-title');
			chevron(ih);
			append(ih, itemIcon(t, it, running));
			const title = append(ih, $('span.intent-item-text'));
			append(title, $('span.intent-item-title')).textContent = itemTitleText(it);
			append(title, $('span.intent-item-state')).textContent = state;
			if (place) {
				append(title, $('span.intent-run-order')).textContent = place;
			}
			return ih;
		});
	}

	private itemBody(it: IIntentItem): IKeyedPart[] {
		const w = intentWords();
		const entries = this.ofItem.get(it.n) ?? [];
		// CI-249: what the item has to give and what it really produced so far
		const made = itemMadeText(this.t, it);
		const shortfall = itemShortfall(it);
		// CI-255: a piece of a split item says what it is for; the first one lists what was tried for that goal
		const first = firstGoalText(it);
		const tried = triedLines(this.t, it);
		const produced = !!it.made && (it.made.changes.length + it.made.checks.length + it.made.found.length) > 0;
		return [
			...(first ? [still('first', first, () => $('.intent-done-when.intent-first-goal', undefined, first))] : []),
			...(it.doneWhen ? [still('done', it.doneWhen, () => $('.intent-done-when', undefined, `${w.doneWhen}${COLON}${it.doneWhen}`))] : []),
			...(it.whyHere && this.t.items.length > 1 ? [still('why', it.whyHere, () => $('.intent-why-here', undefined, it.whyHere!))] : []),
			...(made ? [still('made', [made, produced], () => $('.intent-done-when.intent-made', { 'data-produced': String(produced) }, made))] : []),
			...(tried.length ? [still('tried', tried, () => {
				const box = $('.intent-tried');
				append(box, $('.intent-done-when', undefined, w.tried));
				tried.forEach(l => append(box, $('.intent-tried-line', undefined, l)));
				return box;
			})] : []),
			...(shortfall ? [still('shortfall', shortfall, () => $('.intent-done-when.intent-shortfall', undefined, shortfall))] : []),
			...(entries.length ? [this.stepsNode(it, entries)] : []),
			...this.conclusionNode(it)
		];
	}

	/** The steps group of an item. */
	private stepsNode(it: IIntentItem, entries: readonly IRowEntry[]): IKeyedPart {
		const key = treeKey.steps(it.n);
		return {
			key: 'steps', sig: '',
			create: () => { this.forget(key); return this.node('intent-node.intent-steps', key, { 'data-item': String(it.n) }, () => this.drawAgain()); },
			update: el => drawKeyed(el, [
				this.stepsHead(it, entries),
				{
					key: 'body', sig: '', create: () => $('.intent-node-body'),
					// a closed list gets its rows from LAZY_FROM on when it is opened
					update: body => drawKeyed(body, rowsToDraw(this.rows(entries), (el as HTMLDetailsElement).open, body), this.budget)
				}
			])
		};
	}

	private stepsHead(it: IIntentItem, entries: readonly IRowEntry[]): IKeyedPart {
		const w = intentWords();
		const steps = entries.map(x => x.e).filter((e): e is IIntentStepEntry => e.k === 'step');
		const p = this.byNo.size && steps.length && !this.t.light ? itemProgress(this.t, it.n) : undefined;
		const segments = p ? steps.map(stepSegment) : [];
		const laneText = p ? `${p.text}${p.last && !it.output ? ` · ${w.part.progress}${COLON}${w.level[p.last.level]}` : ''}` : '';
		return still('head', [steps.length, laneText, barRuns(segments)], () => {
			const sh = $('summary.intent-node-head');
			chevron(sh);
			append(sh, $('span.intent-steps-title')).textContent = w.stepsNode(steps.length);
			if (p) {
				const lane = append(sh, $('span.intent-lane-progress'));
				segmentBar(lane, segments, p.text);
				append(lane, $('span.intent-lane-text')).textContent = laneText;
			}
			return sh;
		});
	}

	/** The item's conclusion (its part of the final answer). */
	private conclusionNode(it: IIntentItem): IKeyedPart[] {
		const c = this.t.light ? undefined : itemConclusion(this.t, it.n);
		if (!c) {
			return [];
		}
		const w = intentWords();
		const key = treeKey.conclusion(it.n);
		return [still('conclusion', c, () => {
			this.forget(key);
			const cn = this.node('intent-node.intent-conclusion', key, { 'data-item': String(it.n), 'data-check': c.check });
			const chd = append(cn, $('summary.intent-node-head'));
			chevron(chd);
			append(chd, c.check === 'met' ? icon(Codicon.passFilled, 'intent-ok') : c.check === 'partly' ? icon(Codicon.dash, 'intent-part') : icon(Codicon.close, 'intent-bad'));
			append(chd, $('span.intent-conclusion-title')).textContent = w.conclusion;
			const cb = append(cn, $('.intent-node-body'));
			appendWithStepLinks(append(cb, $('.intent-conclusion-text', { ...(c.textAuto ? { 'data-kind': 'auto' } : {}) })), `${c.text}${c.textAuto ? w.auto : ''}`, this.links);
			appendWithStepLinks(append(cb, $('.intent-conclusion-check', { ...(c.checkAuto ? { 'data-kind': 'auto' } : {}) })), `${c.checkLine}${c.checkAuto ? w.auto : ''}`, this.links);
			return cn;
		})];
	}

	/** UI-190: the final evaluation (the overall check, the wrong changes, the next decision): the last node. */
	private finalNode(lines: ReturnType<typeof finalEvalLines>): IKeyedPart {
		return still('final', lines, () => {
			this.forget(treeKey.final);
			const fn = this.node('intent-node.intent-final', treeKey.final);
			const fh = append(fn, $('summary.intent-node-head.intent-group-title'));
			chevron(fh);
			append(fh, icon(Codicon.checklist));
			append(fh, $('span.intent-item-text')).textContent = intentWords().finalHead;
			const fb = append(fn, $('.intent-node-body'));
			for (const l of lines) {
				const row = append(fb, $('.intent-final-line', { ...(l.kind ? { 'data-kind': l.kind } : {}) }));
				if (l.kind === 'wrong' || l.kind === 'fixed') {
					append(row, icon(l.kind === 'wrong' ? Codicon.warning : Codicon.wrench, l.kind === 'wrong' ? 'intent-bad' : 'intent-part'));
				}
				appendWithStepLinks(append(row, $('span.intent-entry-text')), l.text, this.links);
			}
			return fn;
		});
	}

	// --- the rows of a steps group

	private rows(entries: readonly IRowEntry[]): IKeyedPart[] {
		const rows: IKeyedPart[] = [];
		for (let pos = 0; pos < entries.length; pos++) {
			const { e, index } = entries[pos];
			if (e.k !== 'step') {
				rows.push(this.otherRow(e, index));
				continue;
			}
			// UI-190: steps that share one reason ("same as above") are one node
			const members = [{ e, index }];
			for (let next = pos + 1; e.group !== undefined && next < entries.length; next++) {
				const x = entries[next];
				if (x.e.k !== 'step' || x.e.group !== e.group) {
					break;
				}
				members.push({ e: x.e, index: x.index });
			}
			rows.push(members.length > 1 ? this.groupRow(members) : this.stepRow(e, index));
			pos += members.length - 1;
		}
		return rows;
	}

	/** Everything the row of `e` shows, also what it takes from other steps (see stepChain and entryIcon). */
	private entrySig(e: IIntentEntry): string {
		if (e.k !== 'step') {
			return JSON.stringify(e);
		}
		const anchor = e.group !== undefined ? this.byNo.get(e.group) : undefined;
		const fixed = e.decision?.fixStep !== undefined ? this.byNo.get(e.decision.fixStep) : undefined;
		const pending = !e.verdict && !this.t.ended && (e.state === 'running' || e.step >= this.lastStep);
		return JSON.stringify([e, anchor && anchor !== e ? [anchor.why, anchor.expect] : 0, pending, this.running && e.state === 'running', !!fixed?.change, !!this.t.light]);
	}

	private otherRow(e: Exclude<IIntentEntry, IIntentStepEntry>, index: number): IKeyedPart {
		return {
			key: `e${index}`, sig: this.entrySig(e), row: true, create: () => {
				const row = $(`.intent-${e.k}`, { 'data-entry': String(index), ...(e.k === 'replan' && e.capped ? { 'data-capped': 'true' } : {}), ...(e.k === 'replan' && e.aside ? { 'data-aside': 'true' } : {}), ...(e.k === 'replan' && e.split ? { 'data-split': e.split.join(',') } : {}), ...(e.k === 'replan' && e.remind ? { 'data-remind': String(e.remind) } : {}), ...(e.k === 'replan' && e.back ? { 'data-back': e.back } : {}), ...(e.k === 'replan' && e.note ? { 'data-note': e.note } : {}), ...(e.k === 'replan' && e.byModel ? { 'data-by-model': 'true' } : {}) });
				append(row, entryIcon(e, this.running));
				appendWithStepLinks(append(row, $('span.intent-entry-text')), entryText(this.t, e), this.links);
				return row;
			}
		};
	}

	private stepRow(e: IIntentStepEntry, index: number): IKeyedPart {
		return { key: `e${index}`, sig: this.entrySig(e), row: true, create: () => this.makeStep(e, index) };
	}

	private makeStep(e: IIntentStepEntry, index: number): HTMLElement {
		this.forget(index, treeKey.raw(index));
		const w = intentWords();
		const chain = e.no !== undefined;
		const words = entryText(this.t, e);
		const detail = $('.intent-node-body.intent-step-detail');
		let made = false;
		const fill = () => {
			if (made) {
				return;
			}
			made = true;
			if (chain) {
				renderChain(detail, this.t, e, this.links);
			}
			// the raw call: one level deeper, looked up only when it is open
			append(detail, this.rawNode('intent-node.intent-raw', index, e, {}, rh => { append(rh, $('span.intent-raw-title')).textContent = intentWords().toolCall; }));
		};
		const step = this.node('intent-step', index, { 'data-entry': String(index), 'data-state': e.state, ...(e.no !== undefined ? { 'data-no': String(e.no) } : {}), ...(e.verdict ? { 'data-verdict': stepVerdict(e)! } : {}), ...(e.why ? {} : { 'data-no-reason': 'true' }), ...(e.made ? { 'data-made': e.made } : {}), ...(e.wrong ? { 'data-wrong': e.wrong.fixedIn !== undefined ? 'fixed' : 'open' } : {}), ...(e.fixes ? { 'data-fixes': String(e.fixes.step) } : {}) }, fill);
		// a click opens / closes the step only: its ticket IDs are not made into ticket links on the ticket page (the
		// NO_TICKET_MENTIONS_ATTRIBUTE of workspacesExplorer/browser/ticketMentionChips.ts); the IDs in the full call are
		const summary = append(step, $('summary.intent-node-head', { title: 'Click to open this step', 'data-no-ticket-mentions': 'true' }));
		summary.addEventListener('click', fill); // (before it opens, so it never shows empty)
		chevron(summary);
		append(summary, entryIcon(e, this.running));
		const text = append(summary, $('span.intent-entry-text'));
		if (chain) {
			// collapsed: "Step N  Reason -> Result" on one line
			const lines = stepChain(this.t, e);
			const reason = lines[0];
			const result = lines.find(l => l.part === 'result');
			append(text, $('span.intent-step-no')).textContent = w.stepNo(e.no!);
			append(text, $('span.intent-step-why', { ...(reason.kind ? { 'data-kind': reason.kind } : {}) })).textContent = reason.text;
			if (result?.text) {
				append(text, $('span.intent-step-arrow')).textContent = ' → ';
				append(text, $('span.intent-step-result')).textContent = result.text;
			}
			append(text, $('span.intent-step-tool')).textContent = e.tool;
		} else {
			append(text, $('span')).textContent = words;
			append(text, $('span.intent-step-tool')).textContent = e.tool;
		}
		append(summary, copyButton('Copy this step (full call and result)', () => `${chain ? `${intentWords().stepNo(e.no!)}\n${chainText(this.t, e).join('\n')}` : words}\n\n${this.o.stepText(index) ?? e.tool}`, this.writer));
		append(step, detail);
		if (index < LAZY_FROM || step.open) {
			fill();
		}
		return step;
	}

	/** The raw call of step `index`: its full text is looked up only when it is open. */
	private rawNode(cls: string, index: number, e: IIntentStepEntry, attrs: Record<string, string>, head: (summary: HTMLElement) => void): HTMLElement {
		const key = treeKey.raw(index);
		const body = $('.intent-step-body');
		const fill = () => {
			const text = this.o.stepText(index);
			if (body.textContent !== (text ?? e.tool)) {
				body.textContent = text ?? e.tool;
			}
			if (text === undefined || e.state === 'running') {
				this.waiting.set(key, fill);
			} else {
				this.waiting.delete(key);
			}
		};
		const raw = this.node(cls, key, attrs, fill);
		const rh = append(raw, $('summary.intent-node-head'));
		chevron(rh);
		head(rh);
		append(raw, body);
		if (raw.open) {
			fill();
		}
		return raw;
	}

	/** UI-190: a group of steps with one shared reason: one node ("Steps 3-6", Reason -> Result, "4 actions"); open: the reason, each action (its raw call folded), then the group's Result / Check / Progress / Decision once. */
	private groupRow(members: readonly IRowEntry<IIntentStepEntry>[]): IKeyedPart {
		const first = members[0];
		const last = members[members.length - 1].e;
		const anchor = this.byNo.get(first.e.group!) ?? first.e;
		return {
			key: `e${first.index}`, sig: 'group', row: true,
			create: () => {
				this.forget(first.index, treeKey.raw(first.index));
				const made: { el?: HTMLElement } = {};
				made.el = this.node('intent-step.intent-step-group', first.index, { 'data-entry': String(first.index) }, () => {
					if (made.el && !this.groupsMade.has(made.el)) {
						this.drawAgain();
					}
				});
				return made.el;
			},
			update: el => {
				setAttr(el, 'data-group', String(anchor.no ?? ''));
				setAttr(el, 'data-count', String(members.length));
				setAttr(el, 'data-state', last.state);
				setAttr(el, 'data-verdict', last.verdict);
				if (first.index < LAZY_FROM || (el as HTMLDetailsElement).open) {
					this.groupsMade.add(el);
				}
				drawKeyed(el, [
					this.groupHead(members, anchor),
					{
						key: 'body', sig: '', create: () => $('.intent-node-body.intent-step-detail'), update: detail => {
							if (this.groupsMade.has(el)) {
								drawKeyed(detail, this.groupBody(members, anchor));
							}
						}
					}
				]);
			}
		};
	}

	/** Groups whose inner lines were made. */
	private readonly groupsMade = new WeakSet<HTMLElement>();

	private groupHead(members: readonly IRowEntry<IIntentStepEntry>[], anchor: IIntentStepEntry): IKeyedPart {
		const last = members[members.length - 1].e;
		return still('head', [members.length, anchor.why, this.entrySig(last)], () => {
			const w = intentWords();
			const range = w.stepsRange(members[0].e.no ?? 0, last.no ?? 0);
			const summary = $('summary.intent-node-head', { 'data-no-ticket-mentions': 'true' });
			chevron(summary);
			append(summary, entryIcon(last, this.running));
			const text = append(summary, $('span.intent-entry-text'));
			append(text, $('span.intent-step-no')).textContent = range;
			append(text, $('span.intent-step-why')).textContent = anchor.why ?? '';
			const result = stepChain(this.t, last).find(l => l.part === 'result');
			if (result?.text) {
				append(text, $('span.intent-step-arrow')).textContent = ' → ';
				append(text, $('span.intent-step-result')).textContent = result.text;
			}
			append(text, $('span.intent-group-count')).textContent = ` · ${w.actions(members.length)}`;
			const copyText = () => [range, `${w.part.why}${COLON}${anchor.why ?? ''}`, ...members.map(m => `- ${w.stepNo(m.e.no ?? 0)}: ${m.e.act ?? m.e.tool} -> ${m.e.got ?? ''}\n${this.o.stepText(m.index) ?? m.e.tool}`), ...chainText(this.t, last).filter(l => [w.part.result, w.part.check, w.part.progress, w.part.decision].some(label => l.startsWith(label)))].join('\n');
			append(summary, copyButton('Copy these steps (full calls and results)', copyText, this.writer));
			return summary;
		});
	}

	private groupBody(members: readonly IRowEntry<IIntentStepEntry>[], anchor: IIntentStepEntry): IKeyedPart[] {
		const w = intentWords();
		const last = members[members.length - 1].e;
		return [
			still('why', [anchor.why, anchor.expect], () => {
				const box = $('div.intent-chain');
				const line = (part: string, label: string, value: string, kind?: string) => {
					const row = append(box, $(`div.intent-chain-line.intent-chain-${part}`, { 'data-part': part, ...(kind ? { 'data-kind': kind } : {}) }));
					append(row, $('span.intent-chain-label')).textContent = label;
					append(row, $('span.intent-chain-text')).textContent = value;
				};
				line('why', w.part.why, anchor.why ?? '');
				line('expect', w.part.expect, anchor.expect ?? w.notGiven, anchor.expect ? undefined : 'muted');
				return box;
			}),
			{ key: 'actions', sig: '', create: () => $('.intent-group-actions'), update: acts => drawKeyed(acts, members.map(m => this.actionRow(m, m !== members[0]))) },
			// the group's own lines: Result / Check / Progress / Decision (the reason and expected are above)
			still('own', this.entrySig(last), () => {
				const host = $('div');
				renderChain(host, this.t, { ...last, why: anchor.why, expect: anchor.expect, same: false, group: undefined }, this.links, ['why', 'expect', 'action']);
				return isHTMLElement(host.firstElementChild) ? host.firstElementChild : $('div', { style: 'display: none' });
			})
		];
	}

	private actionRow({ e, index }: IRowEntry<IIntentStepEntry>, ownRowBefore: boolean): IKeyedPart {
		return still(`a${index}`, this.entrySig(e), () => {
			this.forget(treeKey.raw(index), ...(ownRowBefore ? [index] : []));
			return this.rawNode('intent-node.intent-raw.intent-action', index, e, { 'data-entry': String(index), 'data-no': String(e.no ?? '') }, rh => {
				append(rh, entryIcon(e, this.running));
				append(rh, $('span.intent-action-text')).textContent = `${intentWords().stepNo(e.no ?? 0)}${COLON}${e.act ?? e.tool}${e.got ? ` → ${e.got}` : ''}`;
			});
		});
	}
}

const drawings = new WeakMap<HTMLElement, TimelineDrawing>();

/** Draws `t` into `parent`. CI-248: again for the same parent: only the new and changed steps are made, the rest stays. */
export function renderIntentTimeline(parent: HTMLElement, t: IIntentTimeline, o: IIntentTimelineViewOptions): void {
	let drawing = drawings.get(parent);
	if (!drawing?.alive) {
		drawing?.stop();
		drawing = new TimelineDrawing(parent);
		drawings.set(parent, drawing);
	}
	drawing.draw(t, o);
}

/** UI-208: goes to step `no` of the timeline drawn in `parent`, opens it and makes it visible. False: there is none. */
export function goToIntentStep(parent: HTMLElement, no: number): boolean {
	return drawings.get(parent)?.goTo(no) ?? false;
}

/** UI-208: the step numbers of `t` in a text beside the timeline drawn in `parent()`. */
export function intentStepLinks(t: IIntentTimeline, parent: () => HTMLElement | undefined): IStepLinks {
	return {
		has: no => t.entries.some(e => e.k === 'step' && e.no === no),
		go: no => {
			const host = parent();
			if (host) {
				goToIntentStep(host, no);
			}
		}
	};
}
