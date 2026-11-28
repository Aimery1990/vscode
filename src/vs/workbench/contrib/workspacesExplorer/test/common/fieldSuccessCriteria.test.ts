/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	defaultSuccessCriteria, describeNumberRange, describeSuccessCriteriaSummary, describeSuccessCriterion, describeUnsuccessfulValue, evaluateRunSuccessCriteria,
	evaluateSuccessCriteria, hasSuccessCriteria, ISuccessCriteriaFieldLike, likePatternToRegExp, readSuccessCriteria, successCriteriaFields, successCriteriaKindOf,
	syncSelectCriteriaWithOptions, textConditionMatches, toStoredSuccessCriteria
} from '../../common/fieldSuccessCriteria.js';

const OPTIONS = ['Not Run', 'Pass', 'Fail', 'Error', 'Inconc'];
const RESULT: ISuccessCriteriaFieldLike = { id: 'result', label: 'Result', type: 'select', options: OPTIONS, successCriteria: { values: ['Pass'], notJudged: ['Not Run'] } };
const text = (conditions: unknown[]): ISuccessCriteriaFieldLike => ({ label: 'Output', type: 'text', successCriteria: { conditions } });
const num = (criteria: unknown): ISuccessCriteriaFieldLike => ({ label: 'Score', type: 'number', successCriteria: criteria });

suite('fieldSuccessCriteria (UI-39)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('supported kinds', () => {
		assert.strictEqual(successCriteriaKindOf('select'), 'select');
		assert.strictEqual(successCriteriaKindOf('single_select'), 'select');
		assert.strictEqual(successCriteriaKindOf('text'), 'text');
		assert.strictEqual(successCriteriaKindOf('textarea'), 'text');
		assert.strictEqual(successCriteriaKindOf('number'), 'number');
		for (const t of ['multiselect', 'python', 'prompt', 'dynamic_list', 'chat', 'switch', undefined]) {
			assert.strictEqual(successCriteriaKindOf(t), undefined, String(t));
		}
		// criteria on an unsupported type are ignored
		assert.ok(!hasSuccessCriteria({ ...RESULT, type: 'multiselect' }));
		assert.ok(!hasSuccessCriteria({ label: 'Py', type: 'python', successCriteria: { conditions: [{ op: 'equals', value: 'x' }] } }));
	});

	test('select: only success defined, any other value unsuccessful, empty / not judged = no verdict', () => {
		assert.strictEqual(evaluateSuccessCriteria(RESULT, 'Pass'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(RESULT, ' pass '), 'success', 'case-insensitive, trimmed');
		assert.strictEqual(evaluateSuccessCriteria(RESULT, '"Pass"'), 'success', 'quotes of ticket.md');
		for (const v of ['Fail', 'Error', 'Inconc', 'Something else']) {
			assert.strictEqual(evaluateSuccessCriteria(RESULT, v), 'unsuccessful', v);
		}
		assert.strictEqual(evaluateSuccessCriteria(RESULT, 'Not Run'), undefined);
		assert.strictEqual(evaluateSuccessCriteria(RESULT, 'not run'), undefined);
		for (const v of ['', '  ', undefined, null, 'None']) {
			assert.strictEqual(evaluateSuccessCriteria(RESULT, v), undefined, String(v));
		}
		// without notJudged, Not Run is just another value
		const strict = { ...RESULT, successCriteria: { values: ['Pass'] } };
		assert.strictEqual(evaluateSuccessCriteria(strict, 'Not Run'), 'unsuccessful');
		// several success values
		const two = { ...RESULT, successCriteria: { values: ['Pass', 'Inconc'] } };
		assert.strictEqual(evaluateSuccessCriteria(two, 'Inconc'), 'success');
		assert.strictEqual(describeSuccessCriterion(two), 'Result is Pass or Inconc');
		// a value both successful and not judged counts as successful
		assert.deepStrictEqual(readSuccessCriteria({ ...RESULT, successCriteria: { values: ['Pass'], notJudged: ['Pass', 'Not Run'] } }), { kind: 'select', values: ['Pass'], notJudged: ['Not Run'] });
		// nothing picked: incomplete, no verdict
		const none = { ...RESULT, successCriteria: { values: [] } };
		assert.ok(readSuccessCriteria(none));
		assert.ok(!hasSuccessCriteria(none));
		assert.strictEqual(evaluateSuccessCriteria(none, 'Fail'), undefined);
	});

	test('select: legacy UI-38 runOutcome is read with the same behavior', () => {
		const legacy: ISuccessCriteriaFieldLike = { label: 'Result', type: 'select', options: OPTIONS, runOutcome: { success: ['Pass'], unsuccessful: ['Fail', 'Error', 'Inconc'] } };
		assert.deepStrictEqual(readSuccessCriteria(legacy), { kind: 'select', values: ['Pass'], notJudged: ['Not Run'] });
		assert.strictEqual(evaluateSuccessCriteria(legacy, 'Pass'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(legacy, 'Error'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(legacy, 'Not Run'), undefined);
		assert.deepStrictEqual(toStoredSuccessCriteria(readSuccessCriteria(legacy)!), { values: ['Pass'], notJudged: ['Not Run'] });
		// the new key wins over the old one
		assert.deepStrictEqual(readSuccessCriteria({ ...legacy, successCriteria: { values: ['Fail'] } }), { kind: 'select', values: ['Fail'], notJudged: [] });
		assert.strictEqual(readSuccessCriteria({ ...legacy, runOutcome: {} }), undefined);
	});

	test('select: criteria follow the options (remove, rename, order)', () => {
		const field = { ...RESULT, options: ['Pass', 'Not Run', 'Fail'], successCriteria: { values: ['Fail', 'Pass', 'Gone'], notJudged: ['Not Run'] } };
		assert.deepStrictEqual(syncSelectCriteriaWithOptions(field), { values: ['Pass', 'Fail'], notJudged: ['Not Run'] });
		assert.deepStrictEqual(syncSelectCriteriaWithOptions({ ...field, options: ['Passed', 'Not Run', 'Fail'] }, { from: 'Pass', to: 'Passed' }), { values: ['Passed', 'Fail'], notJudged: ['Not Run'] });
		assert.deepStrictEqual(syncSelectCriteriaWithOptions({ ...field, options: ['Fail'] }), { values: ['Fail'] });
	});

	test('text: equals / contains / like with wildcards, case, any of', () => {
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'equals', value: 'OK' }]), 'ok'), 'success', 'ignoreCase defaults to true');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'equals', value: 'OK', ignoreCase: false }]), 'ok'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'equals', value: 'OK' }]), 'OK!'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'contains', value: 'passed' }]), '3 tests PASSED'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'contains', value: 'passed', ignoreCase: false }]), '3 tests PASSED'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'like', value: 'OK*' }]), 'ok - 3 passed'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'like', value: 'OK*' }]), 'NOT OK'), 'unsuccessful', 'like is anchored');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'like', value: 'v?.0' }]), 'v2.0'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'like', value: 'v?.0' }]), 'v12.0'), 'unsuccessful', '? = exactly one character');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'like', value: 'a.b(c)+*' }]), 'a.b(c)+xyz'), 'success', 'regex characters are literal');
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'like', value: 'a.b' }]), 'axb'), 'unsuccessful');
		assert.ok(likePatternToRegExp('*', true).test('anything\nmultiline'));
		// any of
		const anyOf = text([{ op: 'equals', value: 'Done' }, { op: 'contains', value: 'success' }]);
		assert.strictEqual(evaluateSuccessCriteria(anyOf, 'done'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(anyOf, 'Build success'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(anyOf, 'Build failed'), 'unsuccessful');
		assert.strictEqual(describeSuccessCriterion(anyOf), 'Output is "Done" or contains "success"');
		// empty value: not judged; empty condition text never matches, only empty conditions: incomplete
		assert.strictEqual(evaluateSuccessCriteria(anyOf, ''), undefined);
		assert.ok(!textConditionMatches({ op: 'contains', value: '' }, 'x'));
		assert.ok(!hasSuccessCriteria(text([{ op: 'equals', value: '  ' }])));
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'equals', value: '' }, { op: 'equals', value: 'ok' }]), 'ok'), 'success');
		// unknown op falls back to equals; textarea works the same
		assert.strictEqual(evaluateSuccessCriteria(text([{ op: 'regex', value: 'ok' }]), 'OK'), 'success');
		assert.strictEqual(evaluateSuccessCriteria({ label: 'Notes', type: 'textarea', successCriteria: { conditions: [{ op: 'contains', value: 'lgtm' }] } }, 'Review: LGTM'), 'success');
	});

	test('number: equals, ranges with open / closed / missing bounds, invalid = unsuccessful', () => {
		assert.strictEqual(evaluateSuccessCriteria(num({ equals: 5 }), '5'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(num({ equals: 5 }), '5.00'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(num({ equals: 5 }), '5.01'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(num({ equals: '1250.5' }), '1,250.5'), 'success', 'thousands separators, numeric strings');
		const halfOpen = num({ min: 0, minInclusive: true, max: 100, maxInclusive: false });
		assert.strictEqual(evaluateSuccessCriteria(halfOpen, '0'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(halfOpen, '99.9'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(halfOpen, '100'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(halfOpen, '-0.1'), 'unsuccessful');
		const open = num({ min: 0, minInclusive: false, max: 1, maxInclusive: true });
		assert.strictEqual(evaluateSuccessCriteria(open, '0'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(open, '1'), 'success');
		// bounds default to inclusive; either bound optional
		assert.strictEqual(evaluateSuccessCriteria(num({ min: 10 }), '10'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(num({ min: 10 }), '1e6'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(num({ max: 10, maxInclusive: 'false' }), '10'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(num({ max: 10 }), '-50'), 'success');
		// invalid number: unsuccessful; empty: not judged
		assert.strictEqual(evaluateSuccessCriteria(halfOpen, 'abc'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(halfOpen, '12abc'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(halfOpen, ''), undefined);
		// no bound and no equals: incomplete
		assert.ok(!hasSuccessCriteria(num({})));
		assert.strictEqual(evaluateSuccessCriteria(num({}), '3'), undefined);
		// text
		assert.strictEqual(describeNumberRange({ min: 0, minInclusive: true, max: 100, maxInclusive: false }), '[0, 100)');
		assert.strictEqual(describeNumberRange({ minInclusive: true, max: 5, maxInclusive: true }), '(-\u221E, 5]');
		assert.strictEqual(describeSuccessCriterion(halfOpen), 'Score is at least 0 and less than 100');
		assert.strictEqual(describeSuccessCriterion(open), 'Score is more than 0 and at most 1');
		assert.strictEqual(describeSuccessCriterion(num({ equals: 5 })), 'Score is 5');
		assert.deepStrictEqual(toStoredSuccessCriteria(readSuccessCriteria(halfOpen)!), { min: 0, minInclusive: true, max: 100, maxInclusive: false });
		assert.deepStrictEqual(toStoredSuccessCriteria(readSuccessCriteria(num({ max: 3 }))!), { max: 3, maxInclusive: true });
	});

	test('plain-language summary and reason (no arrows, no jargon)', () => {
		assert.strictEqual(describeSuccessCriteriaSummary(RESULT),
			'A run succeeds when Result is Pass. Not Run is not judged (like an empty value). Any other value means an unsuccessful run. An empty Result is not judged. '
			+ 'This is checked when the value changes and at the end of a ticket run. What status the ticket then gets is set in the ticket\'s After a run settings.');
		assert.ok(!/→|->/.test(describeSuccessCriteriaSummary(RESULT)));
		assert.strictEqual(describeSuccessCriteriaSummary({ ...RESULT, successCriteria: { values: [] } }), 'Pick at least one value; until then Result does not decide whether a run succeeded.');
		assert.strictEqual(describeSuccessCriteriaSummary({ label: 'Plain', type: 'select', options: OPTIONS }), '');
		assert.strictEqual(describeUnsuccessfulValue(RESULT, 'Error'), 'Result is Error; a run succeeds when Result is Pass');
		assert.strictEqual(describeUnsuccessfulValue(RESULT, 'Pass'), undefined);
		assert.strictEqual(describeUnsuccessfulValue(RESULT, 'Not Run'), undefined);
	});

	test('defaults when turned on', () => {
		assert.deepStrictEqual(defaultSuccessCriteria({ type: 'select', options: ['Option1', 'Option2', 'Option3'] }), { values: ['Option1'] });
		assert.deepStrictEqual(defaultSuccessCriteria({ type: 'text' }), { conditions: [{ op: 'equals', value: '', ignoreCase: true }] });
		assert.deepStrictEqual(defaultSuccessCriteria({ type: 'number' }), { min: 0, minInclusive: true });
		assert.strictEqual(defaultSuccessCriteria({ type: 'python' }), undefined);
	});

	test('end of a run: every field with criteria must succeed', () => {
		const fields: ISuccessCriteriaFieldLike[] = [RESULT, num({ min: 0, max: 10 }), { label: 'Notes', type: 'textarea' }];
		const values: Record<string, string> = { Result: 'Pass', Score: '3' };
		assert.deepStrictEqual(evaluateRunSuccessCriteria(fields, f => values[f.label!]), []);
		values.Score = '11';
		assert.deepStrictEqual(evaluateRunSuccessCriteria(fields, f => values[f.label!]), [{ label: 'Score', value: '11', criterion: 'Score is at least 0 and at most 10', reason: 'Score is 11; a run succeeds when Score is at least 0 and at most 10' }]);
		values.Result = 'Error';
		assert.deepStrictEqual(evaluateRunSuccessCriteria(fields, f => values[f.label!]).map(u => u.label), ['Result', 'Score']);
		// not judged values do not make a run unsuccessful
		assert.deepStrictEqual(evaluateRunSuccessCriteria(fields, f => f.label === 'Result' ? 'Not Run' : ''), []);
		assert.deepStrictEqual(successCriteriaFields(fields).map(f => f.label), ['Result', 'Score']);
		assert.deepStrictEqual(evaluateRunSuccessCriteria(undefined, () => 'x'), []);
	});
});
