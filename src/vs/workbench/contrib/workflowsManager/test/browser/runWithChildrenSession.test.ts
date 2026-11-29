/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRunTreeNode, summarizeRunWithChildren } from '../../common/ticketRunWithChildren.js';
import { RunEntryState, RunWithChildrenSession } from '../../browser/runWithChildrenEditorInput.js';

function node(id: string, children: IRunTreeNode[] = [], extra: Partial<IRunTreeNode> = {}): IRunTreeNode {
	return { id, folder: `f:${id}`, removed: false, ownPart: true, children, ...extra };
}

suite('UI-48 Run Ticket and Its Children — tab session', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('confirm → running (live states per entry and per ticket, progress) → done (summary, status after)', async () => {
		const tree = node('P', [node('A', [node('G')]), node('B')]);
		const seen: { progress?: string; tree: (RunEntryState | undefined)[] }[] = [];
		const session: RunWithChildrenSession = store.add(new RunWithChildrenSession({ folder: URI.parse('file:///ws/P'), prepared: { tree, infoById: new Map() } }, async (plan, cb) => {
			const items = [];
			for (let i = 0; i < plan.order.length; i++) {
				cb.onStart(i);
				seen.push({ progress: session.progressText, tree: ['f:P', 'f:A', 'f:G', 'f:B'].map(f => session.ticketState(f)) });
				const e = plan.order[i];
				const item = { id: e.id, isRoot: e.isRoot, pass: e.pass, outcome: e.id === 'B' ? 'failed' as const : 'passed' as const, statusAfter: e.id === 'B' ? 'Blocked' : 'Done' };
				items.push(item);
				cb.onItem(i, item);
			}
			return summarizeRunWithChildren('P', 'User', plan.order, items, plan.skipped, 'Blocked');
		}));
		assert.strictEqual(session.phase, 'confirm');
		assert.strictEqual(session.ticketState('f:P'), undefined);
		session.toggle('f:A'); // unchecks A and G
		assert.strictEqual(session.selection.state('f:P'), 'mixed');
		await session.run();
		assert.strictEqual(session.phase, 'done');
		assert.deepStrictEqual(session.runningPlan?.order.map(e => e.id), ['B', 'P']);
		assert.deepStrictEqual(seen, [
			{ progress: 'Running 1 of 2: B…', tree: ['queued', undefined, undefined, 'running'] },
			{ progress: 'Running 2 of 2: P…', tree: ['running', undefined, undefined, 'failed'] }
		]);
		assert.deepStrictEqual([session.entryState(0), session.entryState(1)], ['failed', 'passed']);
		assert.strictEqual(session.statusAfter('f:B'), 'Blocked');
		assert.strictEqual(session.statusAfter('f:P'), 'Blocked'); // the root's final status
		assert.ok(session.summaryText?.startsWith('Ran 2 tickets for P: 1 passed, 1 failed (B)'));
		// toggling is ignored once run; reset goes back to a fresh selection
		session.toggle('f:B');
		assert.strictEqual(session.selection.state('f:B'), 'checked');
		session.reset(session.data);
		assert.strictEqual(session.phase, 'confirm');
		assert.strictEqual(session.selection.state('f:P'), 'checked');
		assert.strictEqual(session.ticketState('f:B'), undefined);
	});

	test('Stop: the entries after the current one end as not run; a runner error is kept for the banner', async () => {
		const tree = node('P', [node('A'), node('B')]);
		const session: RunWithChildrenSession = store.add(new RunWithChildrenSession({ folder: URI.parse('file:///ws/P'), prepared: { tree, infoById: new Map() } }, async (plan, cb) => {
			cb.onStart(0);
			session.stop();
			assert.strictEqual(session.progressText, 'Stopping…');
			assert.ok(cb.isCancelled());
			throw new Error('boom');
		}));
		await session.run();
		assert.strictEqual(session.phase, 'done');
		assert.strictEqual(session.error, 'boom');
		assert.deepStrictEqual([0, 1, 2].map(i => session.entryState(i)), ['cancelled', 'cancelled', 'cancelled']);
	});
});
