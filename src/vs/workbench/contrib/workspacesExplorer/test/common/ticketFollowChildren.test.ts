/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { evaluateCompletion, ICountedTicket } from '../../common/ticketCompletionRule.js';
import {
	canFollow, childOutcome, readFollowChildren, readIndependentFromParent, setFollowChildrenLine, setIndependentFromParentLine
} from '../../common/ticketFollowChildren.js';

const TICKET = [
	'# ANYAG-0138',
	'- **Ticket ID**: ANYAG-0138',
	'- **Status**: In Progress',
	'### Link',
	'- **Link To**: None',
	'- **Linked By**: None',
	''
].join('\n');

suite('ticketFollowChildren (CI-62; CI-131: no status change)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Follow Children switch: default On, written next to the link lines', () => {
		assert.strictEqual(readFollowChildren(TICKET), true);
		const off = setFollowChildrenLine(TICKET, false);
		assert.strictEqual(readFollowChildren(off), false);
		assert.ok(off.includes('- **Linked By**: None\n- **Follow Children**: Off\n'));
		assert.strictEqual(readFollowChildren(setFollowChildrenLine(off, true)), true);
		// CI-131: a leftover "Update Status From Dependencies" line is ignored (the switch goes after Depends On)
		const old = TICKET.replace('- **Linked By**: None\n', '- **Linked By**: None\n- **Depends On**: A-1\n- **Update Status From Dependencies**: On\n');
		assert.ok(setFollowChildrenLine(old, false).includes('- **Depends On**: A-1\n- **Follow Children**: Off\n- **Update Status From Dependencies**: On\n'));
	});

	test('child outcome: by status category (CI-72: no field value is judged), Removed ignored', () => {
		assert.strictEqual(childOutcome({ statusCategory: 'Done' }), 'success');
		assert.strictEqual(childOutcome({ statusCategory: 'Blocked' }), 'failed');
		assert.strictEqual(childOutcome({ statusCategory: 'Done', failing: true }), 'failed');
		assert.strictEqual(childOutcome({ statusCategory: 'In Progress' }), 'unfinished');
		assert.strictEqual(childOutcome({ statusCategory: 'Todo' }), 'unfinished');
		assert.strictEqual(childOutcome({ statusCategory: 'Removed' }), 'ignored');
	});

	test('guards: workspace root tickets and Removed tickets never follow', () => {
		assert.strictEqual(canFollow('workspace', 'In Progress'), false);
		assert.strictEqual(canFollow('task', 'Removed'), false);
		assert.strictEqual(canFollow('test-case', 'In Progress'), true);
	});

	test('Independent from Parent flag (CI-64): default No, Yes written after Follow Children, off removes the line', () => {
		assert.strictEqual(readIndependentFromParent(TICKET), false);
		const on = setIndependentFromParentLine(TICKET, true);
		assert.strictEqual(readIndependentFromParent(on), true);
		assert.ok(on.includes('- **Linked By**: None\n- **Independent from Parent**: Yes\n'));
		assert.strictEqual(setIndependentFromParentLine(on, false), TICKET);
		assert.strictEqual(setIndependentFromParentLine(TICKET, false), TICKET);
		assert.strictEqual(setIndependentFromParentLine(on, true), on);
		const withFollow = setIndependentFromParentLine(setFollowChildrenLine(TICKET, false), true);
		assert.ok(withFollow.includes('- **Follow Children**: Off\n- **Independent from Parent**: Yes\n'));
		assert.strictEqual(readIndependentFromParent(TICKET.replace('- **Linked By**: None', '- **Linked By**: None\n- **Independent from Parent**: No')), false);
		assert.strictEqual(readIndependentFromParent(TICKET.replace('- **Linked By**: None', '- **Linked By**: None\n- **Independent from Parent**: yes')), true);
	});

	test('independent children (CI-64) are left out of the completion check', () => {
		assert.strictEqual(childOutcome({ statusCategory: 'Todo', independent: true }), 'ignored');
		assert.strictEqual(childOutcome({ statusCategory: 'Blocked', independent: true }), 'ignored');
		assert.strictEqual(childOutcome({ statusCategory: 'Done', failing: true, independent: true }), 'ignored');
		assert.strictEqual(childOutcome({ statusCategory: 'Todo', independent: false }), 'unfinished');
		const counted = (inputs: { id: string; independent?: boolean; statusCategory: 'Todo' | 'Done' | 'Blocked' }[]): ICountedTicket[] =>
			inputs.flatMap(i => { const o = childOutcome(i); return o === 'ignored' ? [] : [{ id: i.id, outcome: o }]; });
		const check = (children: ICountedTicket[]) => evaluateCompletion({ ownRun: { state: 'passed' }, followChildren: true, children }).result;
		assert.strictEqual(check(counted([{ id: 'TC-1', statusCategory: 'Done' }, { id: 'FX-1', statusCategory: 'Todo', independent: true }])), 'done');
		assert.strictEqual(check(counted([{ id: 'TC-1', statusCategory: 'Done' }, { id: 'FX-1', statusCategory: 'Todo' }])), 'waiting');
		assert.strictEqual(check(counted([{ id: 'TC-1', statusCategory: 'Done' }, { id: 'FX-1', statusCategory: 'Blocked', independent: true }])), 'done');
		assert.strictEqual(check(counted([{ id: 'FX-1', statusCategory: 'Done', independent: true }])), 'none');
	});
});
