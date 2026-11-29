/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { describeSkippedSteps, describeStepCounts, IStepCounts } from './stepOutcome.js';

/**
 * "Run Ticket and Its Children" (CI-75), the pure part: what can run (a tree mirroring the workspace tree, plus the
 * dependencies outside it), what the user selected, the run order, and the summary.
 *
 * What runs: every selected ticket that has an own part (runnable cards, see ticketCompletionRule.ts). Removed tickets
 * are left out with everything below them. Independent children are offered and run too (they just do not count
 * toward their parent). Tickets with nothing to run stay in the tree (greyed) only to keep its shape.
 *
 * Dependencies outside the tree: when a selected ticket's Depends On names a ticket outside the tree, that ticket is
 * offered under "Also needed (dependencies outside this tree)" (checked by default); their own Depends On is followed
 * transitively, their children are not included.
 *
 * Run order: a topological order of a graph whose edges are "a child runs before its parent" (for every selected
 * tree ticket) and "a dependency runs before the ticket that depends on it". Ties: externals first (in the order they
 * were found), then the tree's post-order (children in ID order). When the graph has a cycle (e.g. a grandchild
 * Depends On its grandparent, while the grandparent must run after its descendants), it is broken deterministically:
 * a dependency target among the waiting tickets runs once early (pass 1, for the tickets that depend on it; preferred:
 * one that only waits for its children, then the lowest rank), and again after its children (pass 2): [GP, GC, P, GP]. A ticket runs at most twice; a cycle that
 * cannot be broken this way (a ticket already run once, or no dependency target) forces the lowest-ranked waiting
 * ticket to run now (its final run), so the planner always ends.
 *
 * Execution: a failing ticket does not stop the queue (the parent still runs); a ticket that waits for a person (a
 * Button Group gate) is left waiting and the queue goes on.
 */

/** One ticket of the tree under the ticket that is run. */
export interface IRunTreeNode {
	readonly id: string;
	/** Folder URI (string), what the runtime runs; also the node's key in a selection. */
	readonly folder: string;
	readonly title?: string;
	readonly status?: string;
	/** Its type (lower case, as the Workspaces tree draws it) and labels (UI-48). */
	readonly type?: string;
	readonly labels?: readonly string[];
	readonly removed: boolean;
	readonly ownPart: boolean;
	/** It has a Button Group: its run waits for a person. */
	readonly waitsForPerson?: boolean;
	readonly independent?: boolean;
	/** Its Depends On IDs (upper case). */
	readonly dependsOn?: readonly string[];
	readonly children: readonly IRunTreeNode[];
}

/** A ticket outside the tree that a selected ticket depends on (directly or transitively). */
export interface IExternalTicket {
	readonly id: string;
	readonly folder: string;
	readonly title?: string;
	readonly status?: string;
	readonly type?: string;
	readonly labels?: readonly string[];
	readonly removed?: boolean;
	readonly ownPart: boolean;
	readonly waitsForPerson?: boolean;
	readonly dependsOn?: readonly string[];
}

export interface IRunPlanEntry {
	readonly id: string;
	readonly folder: string;
	readonly isRoot: boolean;
	/** Outside the tree ("Also needed"). */
	readonly external?: boolean;
	/** 1, or 2 for the second run of a ticket in a cycle. */
	readonly pass: 1 | 2;
	/** On both runs of a ticket that runs twice. */
	readonly note?: string;
	readonly waitsForPerson?: boolean;
}

export interface IRunPlan {
	/** What runs, in order (numbered 1, 2, 3… in the panel). */
	readonly order: readonly IRunPlanEntry[];
	/** What does not run, and why. */
	readonly skipped: readonly { readonly id: string; readonly reason: string }[];
}

/** Reason of a ticket that is skipped because it has no runnable cards. */
export const NOTHING_TO_RUN_REASON = 'nothing to run';
/** Reason of a Removed ticket (its sub-tree is skipped too). */
export const REMOVED_REASON = 'Removed';
/** Reason of a ticket the user unchecked. */
export const UNCHECKED_REASON = 'not selected';

/** Children in ID order (numeric aware). */
function sortedChildren(node: IRunTreeNode): IRunTreeNode[] {
	return [...node.children].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/** Every node of the tree (pre-order). */
export function allTreeNodes(root: IRunTreeNode): IRunTreeNode[] {
	const out: IRunTreeNode[] = [];
	const visit = (n: IRunTreeNode) => {
		out.push(n);
		sortedChildren(n).forEach(visit);
	};
	visit(root);
	return out;
}

/** The keys (folders) of every node that is not Removed (nor below a Removed one): the default selection. */
export function defaultTreeSelection(root: IRunTreeNode): Set<string> {
	const keys = new Set<string>();
	const visit = (n: IRunTreeNode) => {
		if (n.removed) {
			return;
		}
		keys.add(n.folder);
		n.children.forEach(visit);
	};
	visit(root);
	return keys;
}

/** The selected tree nodes (a node counts only when it and every ancestor is selected and none is Removed). */
function selectedTreeNodes(root: IRunTreeNode, checked: ReadonlySet<string>): { nodes: IRunTreeNode[]; parentOf: Map<string, string>; skipped: { id: string; reason: string }[] } {
	const nodes: IRunTreeNode[] = [];
	const parentOf = new Map<string, string>();
	const skipped: { id: string; reason: string }[] = [];
	const visit = (n: IRunTreeNode, parent: IRunTreeNode | undefined) => {
		if (n.removed) {
			skipped.push({ id: n.id, reason: REMOVED_REASON });
			return;
		}
		if (!checked.has(n.folder)) {
			skipped.push({ id: n.id, reason: UNCHECKED_REASON });
			return;
		}
		nodes.push(n);
		if (parent) {
			parentOf.set(n.folder, parent.folder);
		}
		sortedChildren(n).forEach(c => visit(c, n));
	};
	visit(root, undefined);
	return { nodes, parentOf, skipped };
}

/**
 * The dependencies outside the tree that the selected tree tickets need, transitively, in the order found (breadth
 * first). `infoById` knows the workspace's tickets; unknown IDs and Removed tickets are left out. Tickets inside the
 * tree (selected or not) are never external.
 */
export function collectExternalDependencies(root: IRunTreeNode, checked: ReadonlySet<string>, infoById: ReadonlyMap<string, IExternalTicket>): IExternalTicket[] {
	const inTree = new Set(allTreeNodes(root).map(n => n.id.toUpperCase()));
	const { nodes } = selectedTreeNodes(root, checked);
	const found: IExternalTicket[] = [];
	const seen = new Set<string>();
	let frontier = nodes.flatMap(n => n.dependsOn ?? []);
	while (frontier.length > 0) {
		const next: string[] = [];
		for (const raw of frontier) {
			const id = raw.toUpperCase();
			if (seen.has(id) || inTree.has(id)) {
				continue;
			}
			seen.add(id);
			const info = infoById.get(id);
			if (!info || info.removed) {
				continue;
			}
			found.push(info);
			next.push(...(info.dependsOn ?? []));
		}
		frontier = next;
	}
	return found;
}

interface IGraphNode {
	readonly key: string;
	readonly id: string;
	readonly folder: string;
	readonly rank: number;
	readonly ownPart: boolean;
	readonly isRoot: boolean;
	readonly external: boolean;
	readonly waitsForPerson: boolean;
}

/**
 * The run order (see the top of this file). `checked`: the selected tree nodes' folders; `externals`: the offered
 * external dependencies; `externalChecked`: the selected ones (default: all).
 */
export function planRunGraph(root: IRunTreeNode, checked: ReadonlySet<string>, externals: readonly IExternalTicket[] = [], externalChecked?: ReadonlySet<string>): IRunPlan {
	const { nodes: treeNodes, parentOf, skipped } = selectedTreeNodes(root, checked);
	const graph = new Map<string, IGraphNode>();
	const byId = new Map<string, string>();
	externals.forEach((e, i) => {
		if (externalChecked && !externalChecked.has(e.folder)) {
			skipped.push({ id: e.id, reason: UNCHECKED_REASON });
			return;
		}
		graph.set(e.folder, { key: e.folder, id: e.id, folder: e.folder, rank: i - externals.length, ownPart: e.ownPart, isRoot: false, external: true, waitsForPerson: !!e.waitsForPerson });
		byId.set(e.id.toUpperCase(), e.folder);
	});
	// tree ranks: post-order index (children in ID order before their parent)
	const postOrder: IRunTreeNode[] = [];
	const selectedKeys = new Set(treeNodes.map(n => n.folder));
	const visit = (n: IRunTreeNode) => {
		sortedChildren(n).filter(c => selectedKeys.has(c.folder)).forEach(visit);
		postOrder.push(n);
	};
	if (selectedKeys.has(root.folder)) {
		visit(root);
	}
	postOrder.forEach((n, i) => {
		graph.set(n.folder, { key: n.folder, id: n.id, folder: n.folder, rank: i, ownPart: n.ownPart, isRoot: n === root, external: false, waitsForPerson: !!n.waitsForPerson });
		if (!byId.has(n.id.toUpperCase())) {
			byId.set(n.id.toUpperCase(), n.folder);
		}
	});

	// edges: from → to means "from runs before to"; kind: child (child before parent) / dep (dependency before dependent)
	const out = new Map<string, Map<string, 'child' | 'dep'>>();
	const inCount = new Map<string, number>();
	for (const key of graph.keys()) {
		out.set(key, new Map());
		inCount.set(key, 0);
	}
	const addEdge = (from: string, to: string, kind: 'child' | 'dep') => {
		if (from === to || !graph.has(from) || !graph.has(to) || out.get(from)!.has(to)) {
			return;
		}
		out.get(from)!.set(to, kind);
		inCount.set(to, inCount.get(to)! + 1);
	};
	for (const [child, parent] of parentOf) {
		addEdge(child, parent, 'child');
	}
	const dependsOf = (key: string): readonly string[] => {
		const tree = treeNodes.find(n => n.folder === key);
		return tree ? (tree.dependsOn ?? []) : (externals.find(e => e.folder === key)?.dependsOn ?? []);
	};
	for (const key of graph.keys()) {
		for (const depId of dependsOf(key)) {
			const depKey = byId.get(depId.toUpperCase());
			if (depKey) {
				addEdge(depKey, key, 'dep');
			}
		}
	}

	const order: IRunPlanEntry[] = [];
	const remaining = new Set(graph.keys());
	const firstPassDone = new Set<string>();
	const notes = new Map<string, string>();
	const byRank = (a: string, b: string) => graph.get(a)!.rank - graph.get(b)!.rank;
	const emit = (key: string, pass: 1 | 2) => {
		const n = graph.get(key)!;
		order.push({ id: n.id, folder: n.folder, isRoot: n.isRoot, pass, ...(n.external ? { external: true } : {}), ...(n.waitsForPerson ? { waitsForPerson: true } : {}) });
	};
	const removeNode = (key: string) => {
		remaining.delete(key);
		for (const to of out.get(key)!.keys()) {
			inCount.set(to, inCount.get(to)! - 1);
		}
		out.get(key)!.clear();
	};
	// safety: every step emits a ticket; at most 2 per ticket
	let guard = graph.size * 2 + 1;
	while (remaining.size > 0 && guard-- > 0) {
		const ready = [...remaining].filter(k => inCount.get(k)! <= 0).sort(byRank);
		if (ready.length > 0) {
			const key = ready[0];
			emit(key, firstPassDone.has(key) ? 2 : 1);
			removeNode(key);
			continue;
		}
		// a cycle: run a dependency target early once (pass 1), for the tickets that depend on it
		// (preferred: one that only waits for its children, like a grandparent a grandchild depends on)
		const inKinds = (key: string) => [...remaining].filter(k => out.get(k)!.has(key)).map(k => out.get(k)!.get(key)!);
		const onlyChildren = (key: string) => inKinds(key).every(kind => kind === 'child');
		const candidates = [...remaining].filter(k => !firstPassDone.has(k) && [...out.get(k)!.entries()].some(([to, kind]) => kind === 'dep' && remaining.has(to)))
			.sort((a, b) => (onlyChildren(a) === onlyChildren(b) ? byRank(a, b) : onlyChildren(a) ? -1 : 1));
		if (candidates.length > 0) {
			const key = candidates[0];
			const dependents: string[] = [];
			for (const [to, kind] of [...out.get(key)!.entries()]) {
				if (kind === 'dep' && remaining.has(to)) {
					dependents.push(graph.get(to)!.id);
					out.get(key)!.delete(to);
					inCount.set(to, inCount.get(to)! - 1);
				}
			}
			firstPassDone.add(key);
			const waitsFor = new Set(inKinds(key));
			const again = waitsFor.has('child') && waitsFor.has('dep') ? 'its children and the tickets it depends on' : waitsFor.has('dep') ? 'the tickets it depends on' : 'its children';
			notes.set(key, `Runs twice: first because ${dependents.join(', ')} ${dependents.length === 1 ? 'depends' : 'depend'} on it, again after ${again}.`);
			emit(key, 1);
			continue;
		}
		// cannot be broken that way: the lowest-ranked waiting ticket runs now (its final run)
		const key = [...remaining].sort(byRank)[0];
		emit(key, firstPassDone.has(key) ? 2 : 1);
		removeNode(key);
	}

	// tickets with nothing to run keep the order's shape only
	const final: IRunPlanEntry[] = [];
	for (const e of order) {
		const n = graph.get(e.folder)!;
		if (!n.ownPart) {
			if (e.pass === 1 && !final.some(f => f.folder === e.folder) && !skipped.some(s => s.id === e.id)) {
				skipped.push({ id: e.id, reason: NOTHING_TO_RUN_REASON });
			}
			continue;
		}
		const note = notes.get(e.folder);
		final.push(note ? { ...e, note } : e);
	}
	return { order: final, skipped };
}

/** The run order with everything selected (the tree minus Removed tickets, every external dependency). */
export function planRunWithChildren(root: IRunTreeNode, externals: readonly IExternalTicket[] = []): IRunPlan {
	return planRunGraph(root, defaultTreeSelection(root), externals);
}

// ---------------------------------------------------------------------------------------------------------------
// Selection (the confirmation panel's checkboxes)
// ---------------------------------------------------------------------------------------------------------------

export type SelectionState = 'checked' | 'unchecked' | 'mixed';

/**
 * The confirmation panel's model: one checkbox per tree node and per external dependency. Unchecking a node unchecks
 * its whole sub-tree; checking a node checks its sub-tree and its ancestors (a ticket runs only with its path). A node
 * shows `mixed` when it is checked but part of its sub-tree is not. Removed tickets are never selectable.
 */
export class RunWithChildrenSelection {
	private readonly _checked: Set<string>;
	private readonly _externalChecked = new Set<string>();
	private readonly _parent = new Map<string, IRunTreeNode>();
	private readonly _byKey = new Map<string, IRunTreeNode>();
	private _externals: IExternalTicket[] = [];

	constructor(readonly root: IRunTreeNode, private readonly _infoById: ReadonlyMap<string, IExternalTicket>) {
		this._checked = defaultTreeSelection(root);
		const visit = (n: IRunTreeNode) => {
			this._byKey.set(n.folder, n);
			for (const c of n.children) {
				this._parent.set(c.folder, n);
				visit(c);
			}
		};
		visit(root);
		this._refreshExternals(true);
	}

	private _refreshExternals(checkNew: boolean): void {
		const before = new Set(this._externals.map(e => e.folder));
		this._externals = collectExternalDependencies(this.root, this._checked, this._infoById);
		for (const e of this._externals) {
			if (checkNew && !before.has(e.folder)) {
				this._externalChecked.add(e.folder);
			}
		}
	}

	get externals(): readonly IExternalTicket[] {
		return this._externals;
	}

	isSelectable(key: string): boolean {
		const node = this._byKey.get(key);
		if (!node) {
			return this._externals.some(e => e.folder === key);
		}
		for (let n: IRunTreeNode | undefined = node; n; n = this._parent.get(n.folder)) {
			if (n.removed) {
				return false;
			}
		}
		return true;
	}

	state(key: string): SelectionState {
		if (this._externals.some(e => e.folder === key)) {
			return this._externalChecked.has(key) ? 'checked' : 'unchecked';
		}
		const node = this._byKey.get(key);
		if (!node || !this._checked.has(key)) {
			return 'unchecked';
		}
		const below = allTreeNodes(node).slice(1).filter(n => this.isSelectable(n.folder));
		return below.every(n => this._checked.has(n.folder)) ? 'checked' : 'mixed';
	}

	/** Toggles a node (or an external): unchecked / mixed → checked (with its sub-tree), checked → unchecked. */
	toggle(key: string): void {
		if (this._externals.some(e => e.folder === key)) {
			if (this._externalChecked.has(key)) {
				this._externalChecked.delete(key);
			} else {
				this._externalChecked.add(key);
			}
			return;
		}
		const node = this._byKey.get(key);
		if (!node || !this.isSelectable(key)) {
			return;
		}
		const check = this.state(key) !== 'checked';
		for (const n of allTreeNodes(node)) {
			if (!this.isSelectable(n.folder)) {
				continue;
			}
			if (check) {
				this._checked.add(n.folder);
			} else {
				this._checked.delete(n.folder);
			}
		}
		if (check) {
			for (let p = this._parent.get(key); p; p = this._parent.get(p.folder)) {
				this._checked.add(p.folder);
			}
		}
		this._refreshExternals(true);
	}

	plan(): IRunPlan {
		return planRunGraph(this.root, this._checked, this._externals, this._externalChecked);
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------------------------

/**
 * How one ticket's run ended (UI-49: neutral words; most tickets are not tests, so a run "succeeds", it does not
 * "pass"). Only Check cards pass or fail, see IRunCheckResult.
 */
export type RunWithChildrenOutcome = 'succeeded' | 'failed' | 'waiting' | 'cancelled';

/**
 * UI-49: the Check result of one run, only for a ticket that has Check cards (the same "has Checks" notion as the
 * tree's test-result marker, CI-72: hasCheckComponent). No field value is judged here: only what the Check cards said.
 */
export interface IRunCheckResult {
	/** The enabled Check cards of the ticket. */
	readonly total: number;
	/** The Check cards that ran and passed. */
	readonly passed: number;
	/** The first Check card that did not pass. */
	readonly failed?: string;
}

export interface IRunWithChildrenItem {
	readonly id: string;
	readonly outcome: RunWithChildrenOutcome;
	readonly isRoot: boolean;
	readonly pass?: 1 | 2;
	readonly external?: boolean;
	/** The first failed card and why, for a failed run. */
	readonly failedStep?: string;
	readonly error?: string;
	/** The card that waits for a person, for a waiting run. */
	readonly waitingAt?: string;
	/** The ticket's Status after its run (and after its rule re-evaluated it). */
	readonly statusAfter?: string;
	/** A cancelled entry that was running when Stop was clicked (else it never started). */
	readonly stopped?: boolean;
	/** Only for a ticket with Check cards whose run ended. */
	readonly checks?: IRunCheckResult;
	/** CI-78: the step counts of a run that ended (skipped = cards that did not run, e.g. disabled). */
	readonly steps?: IStepCounts;
}

export interface IRunWithChildrenSummary {
	readonly rootId: string;
	readonly runBy: string;
	/** The planned order (what the panel showed). */
	readonly plan: readonly IRunPlanEntry[];
	/** Every run, in order (a ticket in a cycle can appear twice). */
	readonly items: readonly IRunWithChildrenItem[];
	readonly skipped: readonly { readonly id: string; readonly reason: string }[];
	/** Per ticket, by its last run. */
	readonly succeeded: readonly string[];
	readonly failed: readonly string[];
	readonly waiting: readonly string[];
	/** Not run because the user cancelled. */
	readonly cancelled: readonly string[];
	/** The root ticket's Status at the end. */
	readonly rootStatus?: string;
	/** The root ticket's combined result (CI-75) when it is not Done, e.g. "Blocked by ANYAG-0123." */
	readonly rootResult?: string;
}

/** Builds the summary from the runs (pure). A ticket that ran twice counts by its last run. */
export function summarizeRunWithChildren(rootId: string, runBy: string, plan: readonly IRunPlanEntry[], items: readonly IRunWithChildrenItem[], skipped: IRunPlan['skipped'], rootStatus?: string, rootResult?: string): IRunWithChildrenSummary {
	const last = lastItemPerTicket(items);
	const ids = (o: RunWithChildrenOutcome) => [...last.values()].filter(i => i.outcome === o).map(i => i.id);
	return { rootId, runBy, plan, items, skipped, succeeded: ids('succeeded'), failed: ids('failed'), waiting: ids('waiting'), cancelled: ids('cancelled'), rootStatus, rootResult };
}

function lastItemPerTicket(items: readonly IRunWithChildrenItem[]): Map<string, IRunWithChildrenItem> {
	const last = new Map<string, IRunWithChildrenItem>();
	for (const i of items) {
		last.set(i.id, i);
	}
	return last;
}

/**
 * The Check result of a run from its step results (pure): `enabledChecks` = the ticket's enabled Check cards. A Check
 * passes when its step succeeded and its failure was not ignored; the first one that failed (or whose failure was
 * ignored) is named.
 */
export function summarizeRunChecks(steps: readonly { readonly fieldType?: string; readonly fieldLabel?: string; readonly status?: string; readonly failureIgnored?: boolean }[] | undefined, enabledChecks: number): IRunCheckResult {
	const checks = (steps ?? []).filter(s => s.fieldType === 'check' && s.status !== 'skipped');
	const failed = checks.find(s => s.status === 'failed' || s.failureIgnored);
	const passed = checks.filter(s => s.status === 'success' && !s.failureIgnored).length;
	return { total: Math.max(enabledChecks, checks.length), passed, ...(failed ? { failed: failed.fieldLabel || 'Check' } : {}) };
}

/** "Checks passed (2/2)", "Check failed: <name>", "Checks not finished (1/2 passed)" or "No enabled Checks". */
export function describeRunCheckResult(c: IRunCheckResult): string {
	if (c.failed !== undefined) {
		return `Check failed: ${c.failed}`;
	}
	if (c.total === 0) {
		return 'No enabled Checks';
	}
	return c.passed >= c.total ? `Checks passed (${c.passed}/${c.total})` : `Checks not finished (${c.passed}/${c.total} passed)`;
}

/** The neutral run outcome of a planned entry: "Run succeeded", "Run failed at "<step>"", "Waiting for a person", "Not run", "Stopped". */
export function describeRunOutcome(item: Pick<IRunWithChildrenItem, 'outcome' | 'failedStep' | 'stopped' | 'steps'>): string {
	switch (item.outcome) {
		// CI-78: skipped cards did not run: "Run succeeded, 2 skipped (disabled)"
		case 'succeeded': return item.steps?.skippedTotal ? `Run succeeded, ${describeSkippedSteps(item.steps)}` : 'Run succeeded';
		case 'failed': return item.failedStep ? `Run failed at "${item.failedStep}"` : 'Run failed';
		case 'waiting': return 'Waiting for a person';
		case 'cancelled': return item.stopped ? 'Stopped' : 'Not run';
	}
}

/**
 * The look of the summary banner (UI-49): `error` when a run failed; `warning` when a ticket waits for a person, a run
 * was stopped / not run, or the root ended Blocked; `success` only when every run succeeded AND the root is Done (or its
 * Status is unknown); else `neutral` (e.g. every run succeeded but the root is still In Progress).
 */
export type RunSummaryTone = 'success' | 'neutral' | 'warning' | 'error';

export function runSummaryTone(s: IRunWithChildrenSummary, categoryOf: (status: string) => string | undefined): RunSummaryTone {
	if (s.failed.length > 0) {
		return 'error';
	}
	const rootCategory = s.rootStatus ? categoryOf(s.rootStatus) : undefined;
	if (s.waiting.length > 0 || s.cancelled.length > 0 || rootCategory === 'Blocked') {
		return 'warning';
	}
	return !s.rootStatus || rootCategory === 'Done' ? 'success' : 'neutral';
}

/** "Running 3 of 7: ANYAG-0123…" */
export function describeRunProgress(index: number, total: number, id: string): string {
	return `Running ${index} of ${total}: ${id}…`;
}

/** "N tickets will run" (a ticket that runs twice counts once; the runs are counted when they differ). */
export function describeRunCount(plan: IRunPlan): string {
	const tickets = new Set(plan.order.map(e => e.folder)).size;
	const runs = plan.order.length;
	return `${tickets} ticket${tickets === 1 ? '' : 's'} will run${runs !== tickets ? ` (${runs} runs)` : ''}`;
}

/**
 * One paragraph for the tab's banner, the final notification and the AI (UI-49: neutral words): "Ran 3 tickets for
 * ANYAG-0100: 2 succeeded, 1 failed (ANYAG-0102), 0 waiting for a person. Now: 1 Done, 1 Blocked. ANYAG-0100 is Blocked
 * (Blocked by ANYAG-0102)." "Now:" counts the Status of the tickets that ran, by their last run, without the root (it
 * has its own sentence).
 */
export function describeRunWithChildrenSummary(s: IRunWithChildrenSummary): string {
	const ranItems = s.items.filter(i => i.outcome !== 'cancelled');
	const ran = new Set(ranItems.map(i => i.id)).size;
	const part = (n: readonly string[], label: string) => `${n.length} ${label}${n.length > 0 ? ` (${n.join(', ')})` : ''}`;
	const counts = [`${s.succeeded.length} succeeded`, part(s.failed, 'failed'), part(s.waiting, 'waiting for a person')];
	if (s.cancelled.length > 0) {
		counts.push(part(s.cancelled, 'not run (cancelled)'));
	}
	const runs = ranItems.length !== ran ? ` (${ranItems.length} runs)` : '';
	let text = ran === 0 && s.cancelled.length === 0
		? `Nothing to run for ${s.rootId}: no selected ticket has runnable cards.`
		: `Ran ${ran} ticket${ran === 1 ? '' : 's'}${runs} for ${s.rootId}: ${counts.join(', ')}.`;
	const byStatus = new Map<string, number>();
	for (const i of lastItemPerTicket(ranItems).values()) {
		if (!i.isRoot && i.statusAfter) {
			byStatus.set(i.statusAfter, (byStatus.get(i.statusAfter) ?? 0) + 1);
		}
	}
	if (byStatus.size > 0) {
		text += ` Now: ${[...byStatus].map(([status, n]) => `${n} ${status}`).join(', ')}.`;
	}
	// CI-78: tickets whose run skipped cards (they did not run): "ANYAG-0118: 7 steps: 5 succeeded, 2 skipped (disabled)"
	const withSkipped = [...lastItemPerTicket(ranItems).values()].filter(i => i.steps?.skippedTotal);
	if (withSkipped.length > 0) {
		text += ` Skipped cards (did not run): ${withSkipped.map(i => `${i.id}: ${describeStepCounts(i.steps!)}`).join('; ')}.`;
	}
	if (s.rootStatus) {
		text += ` ${s.rootId} is ${s.rootStatus}${s.rootResult ? ` (${s.rootResult.replace(/\.$/, '')})` : ''}.`;
	}
	return text;
}
