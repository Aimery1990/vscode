/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	CompletionResultKind, completionWorkLogSummary, DEPENDS_ON_PANEL_TEXT, evaluateCompletion, FOLLOW_CHILDREN_PANEL_TEXT, ICompletionInput, ICountedTicket, IOwnRun, ownRunFromRecord
} from '../../common/ticketCompletionRule.js';

const AT = '2026-11-28T23:40:00';
const passed: IOwnRun = { state: 'passed', at: AT, runBy: 'User' };
const failed: IOwnRun = { state: 'failed', at: AT, runBy: 'User', failedStep: 'Result Is Pass' };
const notRun: IOwnRun = { state: 'notRun' };
const stopped: IOwnRun = { state: 'stopped', at: AT };
const done = (id: string): ICountedTicket => ({ id, outcome: 'success' });
const runFailed = (id: string): ICountedTicket => ({ id, outcome: 'failed', failure: 'run' });
const blockedStatus = (id: string): ICountedTicket => ({ id, outcome: 'failed', failure: 'status', status: 'Blocked' });
const open = (id: string): ICountedTicket => ({ id, outcome: 'unfinished' });

type Mode = 'children';
function input(_mode: Mode, ownRun: IOwnRun | undefined, list: ICountedTicket[]): ICompletionInput {
	return { ownRun, followChildren: true, children: list };
}

suite('UI-52 completion rule (every ticket is runnable)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('own run from last_run.json: Completed / Failed (also a cleared mark) / Stopped / none', () => {
		assert.deepStrictEqual(ownRunFromRecord({ status: 'Completed', at: AT, runBy: 'User' }), { state: 'passed', at: AT, runBy: 'User' });
		assert.deepStrictEqual(ownRunFromRecord({ status: 'Failed', at: AT, failedStep: 'X' }), { state: 'failed', at: AT, failedStep: 'X' });
		assert.strictEqual(ownRunFromRecord({ status: 'Failed', at: AT, dismissedAt: AT }).state, 'failed');
		assert.strictEqual(ownRunFromRecord({ status: 'Stopped', at: AT }).state, 'stopped');
		assert.strictEqual(ownRunFromRecord(undefined).state, 'notRun');
	});

	// the truth table: own run × children / dependencies
	const table: [string, IOwnRun | undefined, (m: Mode) => ICountedTicket[], CompletionResultKind][] = [
		['passed, all Done', passed, () => [done('A-1'), done('A-2')], 'done'],
		['passed, one in progress', passed, () => [done('A-1'), open('A-2')], 'waiting'],
		['passed, one failed', passed, () => [done('A-1'), runFailed('A-2')], 'blocked'],
		['failed, all Done', failed, () => [done('A-1')], 'blocked'],
		['failed, one in progress', failed, () => [open('A-1')], 'blocked'],
		['failed, one failed', failed, () => [blockedStatus('A-1')], 'blocked'],
		['not run, all Done', notRun, () => [done('A-1')], 'waiting'],
		['not run (undefined), all Done', undefined, () => [done('A-1')], 'waiting'],
		['not run, one in progress', notRun, () => [open('A-1')], 'waiting'],
		['not run, one failed', notRun, () => [runFailed('A-1'), open('A-2'), open('A-3')], 'blocked'],
		['stopped, all Done', stopped, () => [done('A-1')], 'waiting'],
		['stopped, one failed', stopped, () => [runFailed('A-1')], 'blocked'],
		['passed, none', passed, () => [], 'none'],
		['failed, none', failed, () => [], 'none'],
	];
	for (const mode of ['children'] as const) {
		for (const [name, own, list, expected] of table) {
			test(`${mode}: ${name} → ${expected}`, () => {
				assert.strictEqual(evaluateCompletion(input(mode, own, list(mode))).result, expected);
			});
		}
	}

	test('no CI-62 guard: a failed child blocks even while most children are not Done', () => {
		const r = evaluateCompletion(input('children', notRun, [runFailed('C-1'), open('C-2'), open('C-3')]));
		assert.strictEqual(r.result, 'blocked');
		assert.deepStrictEqual(r.reasons, ['Blocked by child C-1.']);
	});

	test('reasons: Done', () => {
		assert.deepStrictEqual(evaluateCompletion(input('children', passed, [done('A-1'), done('A-2')])).reasons, ['Done: last run passed and all children are Done.']);
		assert.deepStrictEqual(evaluateCompletion(input('children', passed, [done('A-1')])).reasons, ['Done: last run passed and child A-1 is Done.']);
		const r = evaluateCompletion(input('children', passed, [done('A-1')]));
		assert.strictEqual(r.tooltip, 'Done: last run passed and child A-1 is Done');
		assert.strictEqual(r.resultLine, 'Done: last run passed and child A-1 is Done.');
	});

	test('reasons: Blocked', () => {
		const child = evaluateCompletion(input('children', passed, [done('A-1'), runFailed('ANYAG-0123')]));
		assert.strictEqual(child.tooltip, 'Blocked by child ANYAG-0123');
		assert.deepStrictEqual(child.failedIds, ['ANYAG-0123']);
		assert.strictEqual(child.ownFailed, false);
		const own = evaluateCompletion(input('children', failed, [done('A-1')]));
		assert.deepStrictEqual(own.reasons, ['Blocked: last run failed at "Result Is Pass".']);
		assert.ok(own.ownFailed);
		assert.strictEqual(evaluateCompletion(input('children', failed, [blockedStatus('ANYAG-0123')])).tooltip, 'Blocked by child ANYAG-0123; its last run failed at "Result Is Pass"');
	});

	test('reasons: waiting', () => {
		assert.deepStrictEqual(evaluateCompletion(input('children', notRun, [done('A-1')])).reasons, ['Waiting: not run yet.']);
		assert.deepStrictEqual(evaluateCompletion(input('children', stopped, [done('A-1')])).reasons, ['Waiting: last run was stopped.']);
		assert.deepStrictEqual(evaluateCompletion(input('children', passed, [done('A-1'), open('A-2')])).reasons, ['Waiting: A-2 not Done yet.']);
		assert.strictEqual(evaluateCompletion(input('children', undefined, [open('A-2')])).tooltip, 'Waiting: not run yet; A-2 not Done yet');
	});

	test('Follow Children off ignores the children', () => {
		assert.strictEqual(evaluateCompletion({ ownRun: passed, followChildren: false, children: [runFailed('C-1')] }).result, 'none');
	});

	test('nothing to follow: no reason', () => {
		const r = evaluateCompletion(input('children', passed, []));
		assert.deepStrictEqual([r.reasons, r.tooltip, r.resultLine], [[], '', '']);
	});

	test('the work log line', () => {
		const r = evaluateCompletion(input('children', passed, [done('A-1'), runFailed('ANYAG-0123')]));
		assert.strictEqual(completionWorkLogSummary(r, 'Blocked'), 'Blocked by child ANYAG-0123. → Blocked');
	});

	test('CI-131 / UI-103 panel text: plain words, no status follows children or dependencies', () => {
		assert.strictEqual(FOLLOW_CHILDREN_PANEL_TEXT, 'Children are tracked here. They don\'t change this ticket\'s status.');
		assert.strictEqual(DEPENDS_ON_PANEL_TEXT, 'The tickets this one depends on. They don\'t change this ticket\'s status.');
		for (const t of [FOLLOW_CHILDREN_PANEL_TEXT, DEPENDS_ON_PANEL_TEXT]) {
			assert.ok(!/status follows/i.test(t), t);
		}
	});

	test('no old wording anywhere', () => {
		const texts: string[] = [FOLLOW_CHILDREN_PANEL_TEXT, DEPENDS_ON_PANEL_TEXT];
		for (const [, own, list] of table) {
			for (const mode of ['children'] as const) {
				const r = evaluateCompletion(input(mode, own, list(mode)));
				texts.push(...r.reasons, r.tooltip, r.resultLine);
			}
		}
		for (const t of texts) {
			assert.ok(!/counted|nothing to run|rule does not apply|own part/i.test(t), t);
		}
	});
});
