/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	buildCheckTicketValue, checkMainOutput, checkSubjectName, criteriaForMode, describeCheckSummary, effectiveCheckConfig, evaluateCheck, ICheckComponentConfig,
	isCheckTicketValue, normalizeCheckTicketValue, pickCheckConfig, runCheckCard
} from '../../common/checkComponent.js';
import { classifyStepFailure, stepFailureOutcome } from '../../common/ignoreError.js';
import { storedComponentResult } from '../../../workflowsManager/common/ticketRunContext.js';

const NOPE_STDERR = 'error: pathspec \'nope\' did not match any file(s) known to git';
const CONTAINS: ICheckComponentConfig = { checkValue: '{checkout_nope}', checkMode: 'text', checkCriteria: { conditions: [{ op: 'contains', value: 'did not match', ignoreCase: true }] } };

suite('Check component (CI-71)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('text: contains (ignore case) passes, output true (CI-72)', () => {
		const r = evaluateCheck(CONTAINS, NOPE_STDERR);
		assert.strictEqual(r.passed, true);
		assert.strictEqual(checkMainOutput(r), true);
		assert.strictEqual(r.actual, NOPE_STDERR);
		assert.strictEqual(r.expected, 'checkout_nope contains "did not match" (ignore case)');
		assert.strictEqual(evaluateCheck(CONTAINS, 'DID NOT MATCH').passed, true);
	});

	test('text: failure says "Expected <criterion>, got <actual>"; output false (CI-72)', () => {
		const r = evaluateCheck(CONTAINS, 'Switched to branch main');
		assert.strictEqual(r.passed, false);
		assert.strictEqual(r.error, 'Expected checkout_nope contains "did not match" (ignore case), got "Switched to branch main"');
		assert.strictEqual(checkMainOutput(r), false);
		assert.strictEqual(evaluateCheck(CONTAINS, '').error, 'Expected checkout_nope contains "did not match" (ignore case), got an empty value');
	});

	test('text: case-sensitive, equals, like, any-of', () => {
		const cs: ICheckComponentConfig = { checkValue: '{x}', checkCriteria: { conditions: [{ op: 'contains', value: 'Error', ignoreCase: false }] } };
		assert.strictEqual(evaluateCheck(cs, 'error').passed, false);
		assert.strictEqual(evaluateCheck(cs, 'Error: x').passed, true);
		const anyOf: ICheckComponentConfig = { checkValue: '{x}', checkCriteria: { conditions: [{ op: 'equals', value: 'OK' }, { op: 'like', value: 'done*' }] } };
		assert.strictEqual(evaluateCheck(anyOf, 'ok').passed, true);
		assert.strictEqual(evaluateCheck(anyOf, 'Done - 3 passed').passed, true);
		assert.strictEqual(evaluateCheck(anyOf, 'not done').passed, false);
		assert.strictEqual(describeCheckSummary(anyOf).startsWith('Passes when x is "OK" (ignore case) or matches the pattern "done*" (ignore case).'), true);
	});

	test('number: equals / range; text is not a number', () => {
		const eq: ICheckComponentConfig = { checkValue: '{exit_code}', checkMode: 'number', checkCriteria: { equals: 1 } };
		assert.strictEqual(evaluateCheck(eq, '1').passed, true);
		assert.strictEqual(evaluateCheck(eq, 1).passed, true);
		assert.strictEqual(evaluateCheck(eq, '0').error, 'Expected exit_code is 1, got "0"');
		const range: ICheckComponentConfig = { checkValue: '{n}', checkMode: 'number', checkCriteria: { min: 0, minInclusive: true, max: 10, maxInclusive: false } };
		assert.strictEqual(evaluateCheck(range, '0').passed, true);
		assert.strictEqual(evaluateCheck(range, '10').passed, false);
		assert.strictEqual(evaluateCheck(range, 'abc').passed, false);
		assert.strictEqual(evaluateCheck(range, '1').expected, 'n is a number at least 0 and less than 10');
	});

	test('incomplete settings fail with what is missing', () => {
		assert.strictEqual(evaluateCheck({ ...CONTAINS, checkValue: '' }, 'x').error, 'Nothing to check: "Value to check" is empty');
		assert.strictEqual(evaluateCheck({ checkValue: '{x}', checkCriteria: { conditions: [{ op: 'contains', value: '' }] } }, 'x').error, 'No condition: type the text to compare with');
		assert.ok(describeCheckSummary({ checkValue: '' }).startsWith('Nothing to check'));
	});

	test('plain-language summary and subject name', () => {
		assert.strictEqual(describeCheckSummary(CONTAINS).split('. ')[0], 'Passes when checkout_nope contains "did not match" (ignore case)');
		assert.strictEqual(checkSubjectName('{checkout_nope}'), 'checkout_nope');
		assert.strictEqual(checkSubjectName('{{a}}'), 'a');
		assert.strictEqual(checkSubjectName('{a} and {b}'), 'the value');
	});

	test('ticket value: own settings win over the template; round trip of the stored result', () => {
		const ticket = pickCheckConfig({ checkCriteria: { conditions: [{ op: 'contains', value: 'something else', ignoreCase: true }] }, checkValue: '' });
		const eff = effectiveCheckConfig(pickCheckConfig(CONTAINS as Record<string, unknown>), ticket);
		assert.strictEqual(eff.checkValue, '{checkout_nope}', 'an empty ticket value keeps the template value');
		assert.deepStrictEqual(eff.checkCriteria, ticket.checkCriteria);
		const result = evaluateCheck(eff, NOPE_STDERR, new Date('2026-11-28T00:00:00Z'), 1);
		const stored = JSON.stringify(buildCheckTicketValue(ticket, result));
		const back = normalizeCheckTicketValue(stored)!;
		assert.ok(isCheckTicketValue(JSON.parse(stored)));
		assert.deepStrictEqual(back.checkLastResult, result);
		assert.strictEqual(result.passed, false, 'the ticket\'s own condition does not match');
		assert.strictEqual(checkMainOutput(back.checkLastResult!), false);
		assert.strictEqual(normalizeCheckTicketValue('plain text'), undefined);
		// the last result is what later cards read when a card runs on its own
		assert.deepStrictEqual(storedComponentResult({ id: 'c', label: 'C', type: 'check' }, stored), { main: false, fields: {} });
	});

	test('CI-72: a result stored before CI-72 ("Passed" / "Failed: ..." text) is read by its passed flag', () => {
		const old = (passed: boolean, output: string) => JSON.stringify({ checkValue: '{x}', checkLastResult: { passed, actual: 'a', expected: 'x is "b"', output, ...(passed ? {} : { error: 'Expected x is "b", got "a"' }) } });
		const passed = normalizeCheckTicketValue(old(true, 'Passed'))!.checkLastResult!;
		const failed = normalizeCheckTicketValue(old(false, 'Failed: Expected x is "b", got "a"'))!.checkLastResult!;
		assert.strictEqual(checkMainOutput(passed), true);
		assert.strictEqual(checkMainOutput(failed), false);
		assert.strictEqual(failed.error, 'Expected x is "b", got "a"', 'the reason is still shown on the card');
		assert.deepStrictEqual(storedComponentResult({ id: 'c', label: 'C', type: 'check' }, old(false, 'Failed: x')), { main: false, fields: {} });
	});

	test('mode change keeps criteria of the same mode, else the default', () => {
		assert.deepStrictEqual(criteriaForMode(CONTAINS, 'text'), CONTAINS.checkCriteria);
		assert.deepStrictEqual(criteriaForMode(CONTAINS, 'number'), { min: 0, minInclusive: true });
	});
});

suite('CI-81 a Check card runs the same in a workflow node as in a ticket', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const resolve = (ctx: Record<string, unknown>) => (text: string) => text.replace(/\{(\w+)\}/g, (m, k) => ctx[k] !== undefined ? String(ctx[k]) : m);
	const node: ICheckComponentConfig = { checkValue: '{out}', checkCriteria: { conditions: [{ op: 'contains', value: 'node-ok', ignoreCase: true }] } };

	test('passing: resolves the {variable}, output true, details carry the result and the configured value', () => {
		const run = runCheckCard(node, resolve({ out: 'NODE-OK\n/tmp' }));
		assert.strictEqual(run.result.passed, true);
		assert.strictEqual(run.output, true);
		assert.strictEqual(run.details.checkValue, '{out}');
		assert.strictEqual(run.details.actual, 'NODE-OK\n/tmp');
	});

	test('not met: output false and the "Expected … got …" error that fails the node (and the run)', () => {
		const run = runCheckCard(node, resolve({ out: 'boom' }));
		assert.strictEqual(run.output, false);
		assert.strictEqual(run.result.error, 'Expected out contains "node-ok" (ignore case), got "boom"');
		// CI-71: a Check that is not met is an error result: "Ignore error" lets the node go on with the output false
		assert.strictEqual(classifyStepFailure('check', run.details), 'errorResult');
		assert.deepStrictEqual(stepFailureOutcome({ type: 'check', ignoreError: true }, run.result.error!, run.output, classifyStepFailure('check', run.details)), { status: 'success', failureIgnored: true, continueRun: true, output: false });
		assert.strictEqual(stepFailureOutcome({ type: 'check' }, run.result.error!, run.output, classifyStepFailure('check', run.details)).continueRun, false);
	});

	test('an incomplete Check is an exception: "Ignore error" does not apply', () => {
		const run = runCheckCard({ checkValue: '{out}', checkCriteria: { conditions: [{ op: 'contains', value: '', ignoreCase: true }] } }, resolve({ out: 'x' }));
		assert.strictEqual(run.result.passed, false);
		assert.strictEqual(classifyStepFailure('check', run.details), 'exception');
		assert.strictEqual(stepFailureOutcome({ type: 'check', ignoreError: true }, run.result.error!, run.output, classifyStepFailure('check', run.details)).ignoreRefused, true);
	});

	test('number mode on a resolved number', () => {
		const range: ICheckComponentConfig = { checkValue: '{n}', checkMode: 'number', checkCriteria: { min: 0, minInclusive: true, max: 10, maxInclusive: true } };
		assert.strictEqual(runCheckCard(range, resolve({ n: 3 })).output, true);
		assert.strictEqual(runCheckCard(range, resolve({ n: 12 })).output, false);
	});
});
