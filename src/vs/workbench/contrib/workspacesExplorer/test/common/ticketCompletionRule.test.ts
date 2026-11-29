/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	AFTER_A_RUN_RULE_NOTE, completionWorkLogSummary, describeCompletionPanel, describeOwnRun, evaluateCompletion, formatPanelTime, hasOwnPart, ICompletionInput, ICountedTicket,
	IOwnRun, isOwnPartComponent, OWN_PART_COMPONENT_TYPES, ownRunFromRecord
} from '../../common/ticketCompletionRule.js';

const AT = '2026-11-28T23:40:00';
const passed: IOwnRun = { state: 'passed', at: AT, runBy: 'User' };
const failed: IOwnRun = { state: 'failed', at: AT, runBy: 'User', failedStep: 'Result Is Pass' };
const notRun: IOwnRun = { state: 'notRun' };
const done = (id: string): ICountedTicket => ({ id, outcome: 'success' });
const runFailed = (id: string): ICountedTicket => ({ id, outcome: 'failed', failure: 'run' });
const blockedStatus = (id: string): ICountedTicket => ({ id, outcome: 'failed', failure: 'status', status: 'Blocked' });
const open = (id: string): ICountedTicket => ({ id, outcome: 'unfinished' });

type Mode = 'children' | 'dependsOn';
function input(mode: Mode, ownRun: IOwnRun | undefined, list: ICountedTicket[]): ICompletionInput {
	return {
		ownPart: ownRun !== undefined,
		ownRun,
		followChildren: mode === 'children',
		followDependencies: mode === 'dependsOn',
		children: mode === 'children' ? list : [],
		dependencies: mode === 'dependsOn' ? list : []
	};
}

suite('CI-75 completion rule', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('own part: runnable cards only, disabled ones do not count', () => {
		for (const type of ['python', 'git', 'shell', 'http_request', 'prompt', 'tts', 'browser', 'check', 'sub_workflow', 'button_group', 'ssh', 'create_tickets', 'run_tickets']) {
			assert.ok(isOwnPartComponent({ type }), type);
			assert.ok(OWN_PART_COMPONENT_TYPES.includes(type));
		}
		for (const type of ['text', 'textarea', 'select', 'multiselect', 'number', 'switch', 'date', 'parameters', 'output', 'display', 'attachment', 'dynamic_list', 'media_player', 'voice_note', 'table', 'get_ticket', 'get_tickets', 'get_outputs']) {
			assert.ok(!isOwnPartComponent({ type }), type);
		}
		assert.ok(!isOwnPartComponent({ type: 'python', disabled: true }));
		assert.ok(hasOwnPart([{ type: 'text' }, { type: 'check' }]));
		assert.ok(!hasOwnPart([{ type: 'text' }, { type: 'select' }]));
		assert.ok(!hasOwnPart(undefined));
	});

	test('own run from last_run.json: Completed / Failed (also a cleared mark) / Stopped / none', () => {
		assert.deepStrictEqual(ownRunFromRecord({ status: 'Completed', at: AT, runBy: 'User' }), { state: 'passed', at: AT, runBy: 'User' });
		assert.deepStrictEqual(ownRunFromRecord({ status: 'Failed', at: AT, failedStep: 'X' }), { state: 'failed', at: AT, failedStep: 'X' });
		assert.strictEqual(ownRunFromRecord({ status: 'Failed', at: AT, dismissedAt: AT }).state, 'failed');
		assert.strictEqual(ownRunFromRecord({ status: 'Stopped', at: AT }).state, 'stopped');
		assert.strictEqual(ownRunFromRecord(undefined).state, 'notRun');
	});

	for (const mode of ['children', 'dependsOn'] as const) {
		const kind = mode === 'children' ? 'child' : 'dependency';
		const kinds = mode === 'children' ? 'children' : 'dependencies';
		test(`${mode}: case 1, both fine → Done`, () => {
			const r = evaluateCompletion(input(mode, passed, [done('A-1'), done('A-2')]));
			assert.strictEqual(r.result, 'done');
			assert.strictEqual(r.resultLine, 'Done.');
			assert.deepStrictEqual(r.reasons, [mode === 'children'
				? 'Done: this ticket\'s own run passed, and all 2 counted children are Done.'
				: 'Done: this ticket\'s own run passed, and every ticket it depends on is Done (A-1, A-2).']);
		});
		test(`${mode}: case 2, own run passed, a ${kind} failed → Blocked by it`, () => {
			const r = evaluateCompletion(input(mode, passed, [done('A-1'), runFailed('ANYAG-0123')]));
			assert.strictEqual(r.result, 'blocked');
			assert.strictEqual(r.reasons.join(' '), 'Blocked by ANYAG-0123: its last run failed. This ticket\'s own run passed.');
			assert.strictEqual(r.resultLine, 'Blocked by ANYAG-0123.');
			assert.strictEqual(r.tooltip, mode === 'children' ? 'Blocked by child ANYAG-0123' : 'Blocked by dependency ANYAG-0123');
			assert.deepStrictEqual(r.failedIds, ['ANYAG-0123']);
			assert.strictEqual(r.ownFailed, false);
		});
		test(`${mode}: case 3, own run failed, ${kinds} fine → Blocked by the own run`, () => {
			const r = evaluateCompletion(input(mode, failed, [done('A-1'), done('A-2')]));
			assert.strictEqual(r.result, 'blocked');
			assert.deepStrictEqual(r.reasons, ['Blocked: this ticket\'s own run failed at "Result Is Pass".']);
			assert.strictEqual(r.resultLine, 'Blocked: this ticket\'s own run failed at "Result Is Pass".');
			assert.strictEqual(r.tooltip, 'Blocked: this ticket\'s own run failed at "Result Is Pass"');
			assert.ok(r.ownFailed);
		});
		test(`${mode}: case 4, both failing → both reasons`, () => {
			const r = evaluateCompletion(input(mode, failed, [blockedStatus('ANYAG-0123'), done('A-2')]));
			assert.strictEqual(r.result, 'blocked');
			assert.deepStrictEqual(r.reasons, ['Blocked: this ticket\'s own run failed at "Result Is Pass".', 'Blocked by ANYAG-0123: its status is Blocked.']);
			assert.strictEqual(r.resultLine, 'Blocked by ANYAG-0123, and this ticket\'s own run failed at "Result Is Pass".');
			assert.strictEqual(r.tooltip, `Blocked: this ticket's own run failed at "Result Is Pass"; Blocked by ${kind} ANYAG-0123`);
		});
		test(`${mode}: waiting, the own part never ran (${kinds} Done) → no change`, () => {
			const r = evaluateCompletion(input(mode, notRun, [done('A-1')]));
			assert.strictEqual(r.result, 'waiting');
			assert.deepStrictEqual(r.reasons, ['Waiting: this ticket\'s own part has not run yet.']);
		});
		test(`${mode}: waiting, own run passed, a ${kind} still in progress → no change`, () => {
			const r = evaluateCompletion(input(mode, passed, [done('A-1'), open('A-2')]));
			assert.strictEqual(r.result, 'waiting');
			assert.deepStrictEqual(r.reasons, ['Waiting for A-2: not Done yet.', 'This ticket\'s own run passed.']);
			assert.strictEqual(r.resultLine, 'Waiting for A-2.');
		});
		test(`${mode}: waiting, a stopped own run is no result`, () => {
			assert.strictEqual(evaluateCompletion(input(mode, { state: 'stopped', at: AT }, [done('A-1')])).result, 'waiting');
		});
		test(`${mode}: a failure wins over waiting (own part never ran, a ${kind} failed)`, () => {
			const r = evaluateCompletion(input(mode, notRun, [runFailed('A-1'), open('A-2')]));
			assert.strictEqual(r.result, 'blocked');
			assert.deepStrictEqual(r.reasons, ['Blocked by A-1: its last run failed.', 'This ticket\'s own part has not run yet.']);
		});
		test(`${mode}: no own part → only the ${kinds} decide (today's behaviour)`, () => {
			assert.strictEqual(evaluateCompletion(input(mode, undefined, [done('A-1'), done('A-2')])).result, 'done');
			assert.deepStrictEqual(evaluateCompletion(input(mode, undefined, [done('A-1'), done('A-2')])).reasons, [mode === 'children' ? 'Done: all 2 counted children are Done.' : 'Done: every ticket it depends on is Done (A-1, A-2).']);
			assert.strictEqual(evaluateCompletion(input(mode, undefined, [done('A-1'), runFailed('A-2')])).reasons.join(' '), 'Blocked by A-2: its last run failed.');
			assert.strictEqual(evaluateCompletion(input(mode, undefined, [done('A-1'), open('A-2')])).result, 'waiting');
		});
		test(`${mode}: nothing counted → the rule does not apply`, () => {
			assert.strictEqual(evaluateCompletion(input(mode, passed, [])).result, 'none');
			assert.strictEqual(evaluateCompletion(input(mode, failed, [])).result, 'none');
		});
	}

	test('the CI-62 guard stays for tickets without an own part, not for tickets with one', () => {
		const list = [runFailed('C-1'), open('C-2'), open('C-3')];
		const noOwn = evaluateCompletion(input('children', undefined, list));
		assert.strictEqual(noOwn.result, 'waiting');
		assert.deepStrictEqual(noOwn.reasons, ['Waiting: C-1 failed, but 2 of 3 children are not Done yet.']);
		assert.strictEqual(evaluateCompletion(input('children', passed, list)).result, 'blocked');
	});

	test('a switch that is off ignores its list', () => {
		const r = evaluateCompletion({ ownPart: true, ownRun: passed, followChildren: false, followDependencies: true, children: [runFailed('C-1')], dependencies: [done('D-1')] });
		assert.strictEqual(r.result, 'done');
	});

	test('children and dependencies together', () => {
		const r = evaluateCompletion({ ownPart: true, ownRun: passed, followChildren: true, followDependencies: true, children: [done('C-1')], dependencies: [done('D-1'), done('D-2')] });
		assert.deepStrictEqual(r.reasons, ['Done: this ticket\'s own run passed, and its counted child C-1 and every ticket it depends on (D-1, D-2) are Done.']);
		const b = evaluateCompletion({ ownPart: true, ownRun: passed, followChildren: true, followDependencies: true, children: [runFailed('C-1')], dependencies: [{ id: 'D-1', outcome: 'failed', failure: 'derived' }] });
		assert.deepStrictEqual(b.reasons, ['Blocked by C-1: its last run failed.', 'Blocked by D-1: it is Blocked.', 'This ticket\'s own run passed.']);
		assert.strictEqual(b.tooltip, 'Blocked by child C-1; Blocked by dependency D-1');
	});

	test('the work log line', () => {
		const r = evaluateCompletion(input('children', passed, [done('A-1'), runFailed('ANYAG-0123')]));
		assert.strictEqual(completionWorkLogSummary(r, 'Blocked'), 'Blocked by ANYAG-0123: its last run failed. This ticket\'s own run passed. → Blocked');
	});

	test('panel text: Follow Children with an own part', () => {
		const i = input('children', passed, [done('A-1'), runFailed('ANYAG-0123'), done('A-2')]);
		assert.deepStrictEqual(describeCompletionPanel('children', i, evaluateCompletion(i)), [
			'Done when: this ticket\'s own run passed, and every counted child is Done.',
			'Blocked when: this ticket\'s own run failed, or any counted child failed.',
			'This ticket: last run passed (Nov 28, 23:40, by User)',
			'Children: 2 of 3 Done. ANYAG-0123 failed.',
			'Result: Blocked by ANYAG-0123.'
		]);
	});

	test('panel text: no own part, Depends On, waiting, off', () => {
		const i = input('children', undefined, [done('A-1'), open('A-2')]);
		assert.deepStrictEqual(describeCompletionPanel('children', i, evaluateCompletion(i)), [
			'This ticket has nothing to run; its children decide.',
			'Done when: every counted child is Done.',
			'Blocked when: any counted child failed.',
			'Children: 1 of 2 Done. Waiting for A-2.',
			'Result: Waiting for A-2.'
		]);
		const d = input('dependsOn', failed, [done('D-1')]);
		assert.deepStrictEqual(describeCompletionPanel('dependsOn', d, evaluateCompletion(d)), [
			'Done when: this ticket\'s own run passed, and every ticket it depends on is Done.',
			'Blocked when: this ticket\'s own run failed, or any ticket it depends on failed.',
			'This ticket: last run failed at "Result Is Pass" (Nov 28, 23:40, by User)',
			'Depends on: 1 of 1 Done.',
			'Result: Blocked: this ticket\'s own run failed at "Result Is Pass".'
		]);
		assert.deepStrictEqual(describeCompletionPanel('dependsOn', input('children', passed, []), evaluateCompletion(input('children', passed, []))), ['Off: this ticket\'s status does not follow the tickets it depends on.']);
		const none = input('children', passed, []);
		assert.deepStrictEqual(describeCompletionPanel('children', none, evaluateCompletion(none)).slice(-2), ['Children: none counted.', 'Result: The rule does not apply: nothing is counted, so "After a run" follows this ticket\'s own run.']);
		assert.ok(!AFTER_A_RUN_RULE_NOTE.includes('+'));
	});

	test('own run text and time', () => {
		assert.strictEqual(formatPanelTime(AT), 'Nov 28, 23:40');
		assert.strictEqual(formatPanelTime('nope'), '');
		assert.strictEqual(describeOwnRun(notRun), 'has not run yet');
		assert.strictEqual(describeOwnRun({ state: 'stopped', at: AT }), 'last run was stopped (Nov 28, 23:40)');
		assert.strictEqual(describeOwnRun({ state: 'passed', at: AT, runBy: 'AI Agent', runByName: 'Claude' }), 'last run passed (Nov 28, 23:40, by AI Agent (Claude))');
	});
});
