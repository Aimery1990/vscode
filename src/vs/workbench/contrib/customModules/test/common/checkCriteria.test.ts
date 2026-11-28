/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	describeNumberRange, INormalizedNumberCriteria, isCheckCriteriaComplete, likePatternToRegExp, numberMatches, parseNumberValue, readCheckCriteriaOf,
	textConditionMatches, toStoredCheckCriteria
} from '../../common/checkCriteria.js';

function textMatches(conditions: unknown[], value: string): boolean {
	const c = readCheckCriteriaOf('text', { conditions });
	return !!c && c.kind === 'text' && c.conditions.some(x => textConditionMatches(x, value));
}

function numMatches(raw: unknown, value: string): boolean {
	const c = readCheckCriteriaOf('number', raw) as INormalizedNumberCriteria;
	const n = parseNumberValue(value);
	return !isNaN(n) && numberMatches(c, n);
}

suite('Check criteria (CI-71 / CI-72)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('text: equals / contains / like with wildcards, case, any of', () => {
		assert.ok(textMatches([{ op: 'equals', value: 'OK' }], 'ok'), 'ignoreCase defaults to true');
		assert.ok(!textMatches([{ op: 'equals', value: 'OK', ignoreCase: false }], 'ok'));
		assert.ok(!textMatches([{ op: 'equals', value: 'OK' }], 'OK!'));
		assert.ok(textMatches([{ op: 'contains', value: 'passed' }], '3 tests PASSED'));
		assert.ok(!textMatches([{ op: 'contains', value: 'passed', ignoreCase: false }], '3 tests PASSED'));
		assert.ok(textMatches([{ op: 'like', value: 'OK*' }], 'ok - 3 passed'));
		assert.ok(!textMatches([{ op: 'like', value: 'OK*' }], 'NOT OK'), 'like is anchored');
		assert.ok(textMatches([{ op: 'like', value: 'v?.0' }], 'v2.0'));
		assert.ok(!textMatches([{ op: 'like', value: 'v?.0' }], 'v12.0'), '? = exactly one character');
		assert.ok(textMatches([{ op: 'like', value: 'a.b(c)+*' }], 'a.b(c)+xyz'), 'regex characters are literal');
		assert.ok(likePatternToRegExp('*', true).test('anything\nmultiline'));
		assert.ok(textMatches([{ op: 'equals', value: 'Done' }, { op: 'contains', value: 'success' }], 'Build success'));
		assert.ok(!textConditionMatches({ op: 'contains', value: '' }, 'x'), 'an empty condition never matches');
		assert.ok(!isCheckCriteriaComplete(readCheckCriteriaOf('text', { conditions: [{ op: 'equals', value: '  ' }] })));
		assert.ok(textMatches([{ op: 'regex', value: 'ok' }], 'OK'), 'unknown op falls back to equals');
	});

	test('number: equals, ranges with open / closed / missing bounds', () => {
		assert.ok(numMatches({ equals: 5 }, '5.00'));
		assert.ok(!numMatches({ equals: 5 }, '5.01'));
		assert.ok(numMatches({ equals: '1250.5' }, '1,250.5'), 'thousands separators, numeric strings');
		const halfOpen = { min: 0, minInclusive: true, max: 100, maxInclusive: false };
		assert.ok(numMatches(halfOpen, '0'));
		assert.ok(!numMatches(halfOpen, '100'));
		assert.ok(!numMatches(halfOpen, 'abc'));
		assert.ok(numMatches({ min: 10 }, '10'), 'bounds default to inclusive');
		assert.ok(!numMatches({ max: 10, maxInclusive: 'false' }, '10'));
		assert.ok(!isCheckCriteriaComplete(readCheckCriteriaOf('number', {})));
		assert.strictEqual(describeNumberRange({ min: 0, minInclusive: true, max: 100, maxInclusive: false }), '[0, 100)');
		assert.deepStrictEqual(toStoredCheckCriteria(readCheckCriteriaOf('number', halfOpen)!), halfOpen);
		assert.deepStrictEqual(toStoredCheckCriteria(readCheckCriteriaOf('number', { max: 3 })!), { max: 3, maxInclusive: true });
	});
});
