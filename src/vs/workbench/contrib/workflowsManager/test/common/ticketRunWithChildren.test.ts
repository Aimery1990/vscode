/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	collectExternalDependencies, defaultTreeSelection, describeRunCheckResult, describeRunCount, describeRunOutcome, describeRunProgress, describeRunWithChildrenSummary, runSummaryTone, summarizeRunChecks, IExternalTicket, IRunTreeNode, planRunGraph,
	planRunWithChildren, RunWithChildrenSelection, summarizeRunWithChildren
} from '../../common/ticketRunWithChildren.js';
import { countStepOutcomes } from '../../common/stepOutcome.js';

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
			{ id: 'C-3', outcome: 'succeeded', isRoot: false },
			{ id: 'P', outcome: 'succeeded', isRoot: true }
		], [], 'Blocked', 'Blocked by C-1.');
		assert.deepStrictEqual([s.succeeded, s.failed, s.waiting], [['C-3', 'P'], ['C-1'], ['C-2']]);
		assert.strictEqual(describeRunWithChildrenSummary(s), 'Ran 4 tickets for P: 2 succeeded, 1 failed (C-1), 1 waiting for a person (C-2). P is Blocked (Blocked by C-1).');
		const twice = summarizeRunWithChildren('GP', 'User', [], [
			{ id: 'GP', outcome: 'succeeded', isRoot: true, pass: 1 }, { id: 'GC', outcome: 'succeeded', isRoot: false }, { id: 'P', outcome: 'succeeded', isRoot: false }, { id: 'GP', outcome: 'failed', isRoot: true, pass: 2 }
		], []);
		assert.strictEqual(describeRunWithChildrenSummary(twice), 'Ran 3 tickets (4 runs) for GP: 2 succeeded, 1 failed (GP), 0 waiting for a person.');
		const c = summarizeRunWithChildren('P', 'User', [], [{ id: 'C-1', outcome: 'succeeded', isRoot: false }, { id: 'P', outcome: 'cancelled', isRoot: true }], [], 'In Progress');
		assert.strictEqual(describeRunWithChildrenSummary(c), 'Ran 1 ticket for P: 1 succeeded, 0 failed, 0 waiting for a person, 1 not run (cancelled) (P). P is In Progress.');
		assert.strictEqual(describeRunWithChildrenSummary(summarizeRunWithChildren('P', 'User', [], [], [{ id: 'P', reason: 'nothing to run' }])), 'Nothing to run for P: no selected ticket has runnable cards.');
	});

	test('UI-49: "Now:" counts the Status after the runs (not the root); the example of the product owner', () => {
		const s = summarizeRunWithChildren('ANYAG-0002', 'User', [], [
			{ id: 'ANYAG-0113', outcome: 'succeeded', isRoot: false, statusAfter: 'Done' },
			{ id: 'ANYAG-0118', outcome: 'succeeded', isRoot: false, statusAfter: 'Done' }
		], [], 'Blocked', 'Blocked by ANYAG-0170.');
		assert.strictEqual(describeRunWithChildrenSummary(s), 'Ran 2 tickets for ANYAG-0002: 2 succeeded, 0 failed, 0 waiting for a person. Now: 2 Done. ANYAG-0002 is Blocked (Blocked by ANYAG-0170).');
		const cat = (st: string) => st === 'Blocked' ? 'Blocked' : st === 'Done' ? 'Done' : 'In Progress';
		assert.strictEqual(runSummaryTone(s, cat), 'warning', 'every run succeeded but the root is Blocked: not the all-green look');
		assert.strictEqual(runSummaryTone({ ...s, rootStatus: 'In Progress' }, cat), 'neutral');
		assert.strictEqual(runSummaryTone({ ...s, rootStatus: 'Done' }, cat), 'success');
		assert.strictEqual(runSummaryTone({ ...s, failed: ['X'] }, cat), 'error');
		const twoStatuses = summarizeRunWithChildren('P', 'User', [], [
			{ id: 'A', outcome: 'succeeded', isRoot: false, statusAfter: 'Done' }, { id: 'B', outcome: 'failed', isRoot: false, statusAfter: 'Blocked' }, { id: 'A', outcome: 'succeeded', isRoot: false, statusAfter: 'Done' }, { id: 'P', outcome: 'succeeded', isRoot: true, statusAfter: 'Blocked' }
		], [], 'Blocked');
		assert.strictEqual(describeRunWithChildrenSummary(twoStatuses), 'Ran 3 tickets (4 runs) for P: 2 succeeded, 1 failed (B), 0 waiting for a person. Now: 1 Done, 1 Blocked. P is Blocked.');
	});

	test('UI-49: run outcome and Check result in neutral words', () => {
		assert.strictEqual(describeRunOutcome({ outcome: 'succeeded' }), 'Run succeeded');
		assert.strictEqual(describeRunOutcome({ outcome: 'failed', failedStep: 'Log Step' }), 'Run failed at "Log Step"');
		assert.strictEqual(describeRunOutcome({ outcome: 'failed' }), 'Run failed');
		assert.strictEqual(describeRunOutcome({ outcome: 'waiting' }), 'Waiting for a person');
		assert.strictEqual(describeRunOutcome({ outcome: 'cancelled' }), 'Not run');
		assert.strictEqual(describeRunOutcome({ outcome: 'cancelled', stopped: true }), 'Stopped');
		const steps = [
			{ fieldType: 'git', fieldLabel: 'Log Step', status: 'success' },
			{ fieldType: 'check', fieldLabel: 'Check A', status: 'success' },
			{ fieldType: 'check', fieldLabel: 'Check Off', status: 'skipped' },
			{ fieldType: 'check', fieldLabel: 'Check B', status: 'success' }
		];
		assert.deepStrictEqual(summarizeRunChecks(steps, 2), { total: 2, passed: 2 });
		assert.strictEqual(describeRunCheckResult(summarizeRunChecks(steps, 2)), 'Checks passed (2/2)');
		const failed = summarizeRunChecks([steps[1], { fieldType: 'check', fieldLabel: 'Check B', status: 'failed' }], 3);
		assert.strictEqual(describeRunCheckResult(failed), 'Check failed: Check B');
		assert.strictEqual(describeRunCheckResult(summarizeRunChecks([{ fieldType: 'check', fieldLabel: 'Check I', status: 'success', failureIgnored: true }], 1)), 'Check failed: Check I');
		assert.strictEqual(describeRunCheckResult(summarizeRunChecks([steps[0]], 2)), 'Checks not finished (0/2 passed)');
		assert.strictEqual(describeRunCheckResult(summarizeRunChecks([], 0)), 'No enabled Checks');
		for (const text of [describeRunOutcome({ outcome: 'succeeded' }), describeRunWithChildrenSummary(summarizeRunWithChildren('P', 'User', [], [{ id: 'P', outcome: 'succeeded', isRoot: true }], [], 'Done'))]) {
			assert.ok(!/\bpass(ed)?\b/i.test(text), `no "pass" for a run: ${text}`);
		}
	});

	test('CI-78: a run with skipped (disabled) cards never reads as "all succeeded"', () => {
		const steps = countStepOutcomes([
			{ status: 'success' }, { status: 'success' }, { status: 'success' }, { status: 'success' }, { status: 'success' },
			{ status: 'skipped', skipReason: 'disabled' }, { status: 'skipped', details: { skipped: true, disabled: true } }
		]);
		assert.strictEqual(describeRunOutcome({ outcome: 'succeeded', steps }), 'Run succeeded, 2 skipped (disabled)');
		assert.strictEqual(describeRunOutcome({ outcome: 'succeeded', steps: countStepOutcomes([{ status: 'success' }]) }), 'Run succeeded');
		const s = summarizeRunWithChildren('P', 'AI Agent', [], [
			{ id: 'C', outcome: 'succeeded', isRoot: false, statusAfter: 'Done', steps },
			{ id: 'P', outcome: 'succeeded', isRoot: true, statusAfter: 'Done', steps: countStepOutcomes([{ status: 'success' }]) }
		], [], 'Done');
		assert.strictEqual(describeRunWithChildrenSummary(s), 'Ran 2 tickets for P: 2 succeeded, 0 failed, 0 waiting for a person. Now: 1 Done. Skipped cards (did not run): C: 7 steps: 5 succeeded, 2 skipped (disabled). P is Done.');
		// a disabled Check did not run: it is not counted as passed
		assert.deepStrictEqual(summarizeRunChecks([{ fieldType: 'check', fieldLabel: 'Off', status: 'skipped' }, { fieldType: 'check', fieldLabel: 'On', status: 'success' }], 1), { total: 1, passed: 1 });
	});
});
