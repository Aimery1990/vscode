/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	collectExternalDependencies, defaultTreeSelection, describeRunCount, describeRunProgress, describeRunWithChildrenSummary, IExternalTicket, IRunTreeNode, planRunGraph,
	planRunWithChildren, RunWithChildrenSelection, summarizeRunWithChildren
} from '../../common/ticketRunWithChildren.js';

function node(id: string, children: IRunTreeNode[] = [], extra: Partial<IRunTreeNode> = {}): IRunTreeNode {
	return { id, folder: `f:${id}`, removed: false, ownPart: true, children, ...extra };
}
function ext(id: string, dependsOn: string[] = [], extra: Partial<IExternalTicket> = {}): IExternalTicket {
	return { id, folder: `f:${id}`, ownPart: true, dependsOn, ...extra };
}
const ids = (plan: { order: readonly { id: string }[] }) => plan.order.map(e => e.id);

suite('CI-75 Run Ticket and Its Children — planner', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('post-order: deepest first, children in ID order, the ticket last', () => {
		const tree = node('P', [
			node('P-2', [node('P-2B'), node('P-2A')]),
			node('P-1', [node('P-1A', [node('P-1A1')])]),
			node('P-10')
		]);
		const plan = planRunWithChildren(tree);
		assert.deepStrictEqual(ids(plan), ['P-1A1', 'P-1A', 'P-1', 'P-2A', 'P-2B', 'P-2', 'P-10', 'P']);
		assert.deepStrictEqual(plan.order.map(e => e.isRoot), [false, false, false, false, false, false, false, true]);
		assert.ok(plan.order.every(e => e.pass === 1 && !e.note));
		assert.deepStrictEqual(plan.skipped, []);
	});

	test('Removed tickets (and everything below) are skipped; nothing-to-run tickets keep the shape only; Independent ones run', () => {
		const tree = node('P', [
			node('C-1', [node('C-1A')], { removed: true }),
			node('C-2', [], { ownPart: false }),
			node('C-3', [], { independent: true }),
			node('C-4', [node('C-4A')], { ownPart: false })
		], { ownPart: false });
		const plan = planRunWithChildren(tree);
		assert.deepStrictEqual(ids(plan), ['C-3', 'C-4A']);
		assert.deepStrictEqual(plan.skipped, [{ id: 'C-1', reason: 'Removed' }, { id: 'C-2', reason: 'nothing to run' }, { id: 'C-4', reason: 'nothing to run' }, { id: 'P', reason: 'nothing to run' }]);
	});

	test('a dependency inside the tree runs before the ticket that depends on it', () => {
		const tree = node('P', [node('A', [], { dependsOn: ['B'] }), node('B')]);
		assert.deepStrictEqual(ids(planRunWithChildren(tree)), ['B', 'A', 'P']);
	});

	test('external dependencies: offered transitively, never their children, unknown / Removed / in-tree IDs left out; they run first', () => {
		const tree = node('P', [node('A', [], { dependsOn: ['X-1', 'B'] }), node('B', [], { dependsOn: ['GONE-1'] })]);
		const info = new Map<string, IExternalTicket>([
			['X-1', ext('X-1', ['X-2'])],
			['X-2', ext('X-2', ['P'])],
			['GONE-1', ext('GONE-1', [], { removed: true })]
		]);
		const externals = collectExternalDependencies(tree, defaultTreeSelection(tree), info);
		assert.deepStrictEqual(externals.map(e => e.id), ['X-1', 'X-2']);
		// X-2 depends on P (the root): a cycle P -> X-2 -> X-1 -> A -> P, broken by running P early once
		const plan = planRunGraph(tree, defaultTreeSelection(tree), externals);
		assert.deepStrictEqual(ids(plan), ['B', 'P', 'X-2', 'X-1', 'A', 'P']);
		assert.deepStrictEqual(plan.order.filter(e => e.external).map(e => e.id), ['X-2', 'X-1']);
		const noCycle = planRunGraph(tree, defaultTreeSelection(tree), [ext('X-1', ['X-2']), ext('X-2')]);
		assert.deepStrictEqual(ids(noCycle), ['X-2', 'X-1', 'B', 'A', 'P']);
		// an unchecked external is left out
		assert.deepStrictEqual(ids(planRunGraph(tree, defaultTreeSelection(tree), [ext('X-1', ['X-2']), ext('X-2')], new Set(['f:X-1']))), ['X-1', 'B', 'A', 'P']);
	});

	test('the grandchild -> grandparent cycle runs exactly [GP, GC, P, GP] with the note on GP', () => {
		const tree = node('GP', [node('P', [node('GC', [], { dependsOn: ['GP'] })])]);
		const plan = planRunWithChildren(tree);
		assert.deepStrictEqual(ids(plan), ['GP', 'GC', 'P', 'GP']);
		assert.deepStrictEqual(plan.order.map(e => e.pass), [1, 1, 1, 2]);
		const note = 'Runs twice: first because GC depends on it, again after its children.';
		assert.deepStrictEqual(plan.order.map(e => e.note), [note, undefined, undefined, note]);
		assert.strictEqual(describeRunCount(plan), '3 tickets will run (4 runs)');
	});

	test('a ticket never runs more than twice, whatever the cycles; the planner always ends', () => {
		// everything depends on everything, inside a deep tree, plus external cycles
		const all = ['R', 'A', 'B', 'C', 'D', 'X-1', 'X-2'];
		const dep = (id: string) => all.filter(o => o !== id);
		const tree = node('R', [node('A', [node('B', [node('C', [], { dependsOn: dep('C') })], { dependsOn: dep('B') })], { dependsOn: dep('A') }), node('D', [], { dependsOn: dep('D') })], { dependsOn: dep('R') });
		const externals = [ext('X-1', dep('X-1')), ext('X-2', dep('X-2'))];
		const plan = planRunGraph(tree, defaultTreeSelection(tree), externals);
		const counts = new Map<string, number>();
		for (const id of ids(plan)) {
			counts.set(id, (counts.get(id) ?? 0) + 1);
		}
		assert.deepStrictEqual([...counts.keys()].sort(), [...all].sort(), 'every ticket runs');
		assert.ok([...counts.values()].every(n => n <= 2), JSON.stringify([...counts]));
		// the same input gives the same order (deterministic)
		assert.deepStrictEqual(ids(planRunGraph(tree, defaultTreeSelection(tree), externals)), ids(plan));
		// a pure dependency cycle outside any tree relation: A <-> B
		const two = planRunWithChildren(node('P', [node('A', [], { dependsOn: ['B'] }), node('B', [], { dependsOn: ['A'] })]));
		assert.deepStrictEqual(ids(two), ['A', 'B', 'A', 'P']);
	});

	test('selection: unchecking a node removes its sub-tree, the parent shows mixed; checking a child re-checks its path', () => {
		const tree = node('P', [node('A', [node('A-1'), node('A-2')]), node('B'), node('R', [node('R-1')], { removed: true })]);
		const sel = new RunWithChildrenSelection(tree, new Map());
		assert.strictEqual(sel.state('f:P'), 'checked');
		assert.strictEqual(sel.isSelectable('f:R'), false);
		sel.toggle('f:A');
		assert.deepStrictEqual([sel.state('f:A'), sel.state('f:A-1'), sel.state('f:A-2'), sel.state('f:P')], ['unchecked', 'unchecked', 'unchecked', 'mixed']);
		assert.deepStrictEqual(ids(sel.plan()), ['B', 'P']);
		assert.ok(sel.plan().skipped.some(s => s.id === 'A' && s.reason === 'not selected'));
		sel.toggle('f:A-2');
		assert.deepStrictEqual([sel.state('f:A'), sel.state('f:A-2'), sel.state('f:A-1')], ['mixed', 'checked', 'unchecked']);
		assert.deepStrictEqual(ids(sel.plan()), ['A-2', 'A', 'B', 'P']);
		sel.toggle('f:P');
		assert.strictEqual(sel.state('f:P'), 'checked', 'mixed -> checked (the whole sub-tree)');
		assert.deepStrictEqual(ids(sel.plan()), ['A-1', 'A-2', 'A', 'B', 'P']);
		sel.toggle('f:P');
		assert.deepStrictEqual(ids(sel.plan()), []);
	});

	test('selection: externals follow the selection and are checked by default', () => {
		const tree = node('P', [node('A', [], { dependsOn: ['X-1'] }), node('B')]);
		const sel = new RunWithChildrenSelection(tree, new Map([['X-1', ext('X-1')]]));
		assert.deepStrictEqual(sel.externals.map(e => e.id), ['X-1']);
		assert.strictEqual(sel.state('f:X-1'), 'checked');
		assert.deepStrictEqual(ids(sel.plan()), ['X-1', 'A', 'B', 'P']);
		sel.toggle('f:X-1');
		assert.deepStrictEqual(ids(sel.plan()), ['A', 'B', 'P']);
		sel.toggle('f:A');
		assert.deepStrictEqual(sel.externals, [], 'A unchecked: nothing needs X-1');
	});

	test('progress and summary texts', () => {
		assert.strictEqual(describeRunProgress(3, 7, 'ANYAG-0123'), 'Running 3 of 7: ANYAG-0123…');
		const s = summarizeRunWithChildren('P', 'User', [], [
			{ id: 'C-1', outcome: 'failed', isRoot: false, failedStep: 'Check' },
			{ id: 'C-2', outcome: 'waiting', isRoot: false, waitingAt: 'Approve' },
			{ id: 'C-3', outcome: 'passed', isRoot: false },
			{ id: 'P', outcome: 'passed', isRoot: true }
		], [], 'Blocked', 'Blocked by C-1.');
		assert.deepStrictEqual([s.passed, s.failed, s.waiting], [['C-3', 'P'], ['C-1'], ['C-2']]);
		assert.strictEqual(describeRunWithChildrenSummary(s), 'Ran 4 tickets for P: 2 passed, 1 failed (C-1), 1 waiting for a person (C-2). P is now Blocked (Blocked by C-1).');
		const twice = summarizeRunWithChildren('GP', 'User', [], [
			{ id: 'GP', outcome: 'passed', isRoot: true, pass: 1 }, { id: 'GC', outcome: 'passed', isRoot: false }, { id: 'P', outcome: 'passed', isRoot: false }, { id: 'GP', outcome: 'failed', isRoot: true, pass: 2 }
		], []);
		assert.strictEqual(describeRunWithChildrenSummary(twice), 'Ran 3 tickets (4 runs) for GP: 2 passed, 1 failed (GP), 0 waiting for a person.');
		const c = summarizeRunWithChildren('P', 'User', [], [{ id: 'C-1', outcome: 'passed', isRoot: false }, { id: 'P', outcome: 'cancelled', isRoot: true }], [], 'In Progress');
		assert.strictEqual(describeRunWithChildrenSummary(c), 'Ran 1 ticket for P: 1 passed, 0 failed, 0 waiting for a person, 1 not run (cancelled) (P). P is now In Progress.');
		assert.strictEqual(describeRunWithChildrenSummary(summarizeRunWithChildren('P', 'User', [], [], [{ id: 'P', reason: 'nothing to run' }])), 'Nothing to run for P: no selected ticket has runnable cards.');
	});
});
