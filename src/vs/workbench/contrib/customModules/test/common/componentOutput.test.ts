/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { dataComponentOutput, describeComponentOutput } from '../../common/componentOutput.js';

suite('Component outputs (CI-72)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('text, textarea, select, date / time: the stored text', () => {
		assert.strictEqual(dataComponentOutput('text', 'hello'), 'hello');
		assert.strictEqual(dataComponentOutput('textarea', 'a\nb'), 'a\nb');
		assert.strictEqual(dataComponentOutput('select', 'Error'), 'Error');
		assert.strictEqual(dataComponentOutput('date', '2026-11-28'), '2026-11-28');
		assert.strictEqual(dataComponentOutput('time', '09:30'), '09:30');
	});

	test('multiselect: a list of text (JSON array, comma text, empty)', () => {
		assert.deepStrictEqual(dataComponentOutput('multiselect', '["Urgent", "Over-Budget"]'), ['Urgent', 'Over-Budget']);
		assert.deepStrictEqual(dataComponentOutput('multiselect', 'A, B'), ['A', 'B']);
		assert.deepStrictEqual(dataComponentOutput('multiselect', ''), []);
		assert.deepStrictEqual(dataComponentOutput('multiselect', ['x', 2]), ['x', '2']);
	});

	test('number: a number; empty stays "", an unresolved {var} stays text', () => {
		assert.strictEqual(dataComponentOutput('number', '12.50'), 12.5);
		assert.strictEqual(dataComponentOutput('number', '-3'), -3);
		assert.strictEqual(dataComponentOutput('number', ''), '');
		assert.strictEqual(dataComponentOutput('number', '{n}'), '{n}');
	});

	test('switch: a boolean', () => {
		assert.strictEqual(dataComponentOutput('switch', 'true'), true);
		assert.strictEqual(dataComponentOutput('switch', 'false'), false);
		assert.strictEqual(dataComponentOutput('switch', 'Yes'), true);
		assert.strictEqual(dataComponentOutput('switch', ''), false);
		assert.strictEqual(dataComponentOutput('boolean', true), true);
	});

	test('ranges: {start, end}', () => {
		assert.deepStrictEqual(dataComponentOutput('date_range', '2026-11-25 ~ 2026-11-30'), { start: '2026-11-25', end: '2026-11-30' });
		assert.deepStrictEqual(dataComponentOutput('time_range', '09:00 ~ 18:00'), { start: '09:00', end: '18:00' });
		assert.deepStrictEqual(dataComponentOutput('datetime_range', '{"start": "a", "end": "b"}'), { start: 'a', end: 'b' });
		assert.deepStrictEqual(dataComponentOutput('date_range', ''), { start: '', end: '' });
	});

	test('every documented shape is visible (chip tooltip)', () => {
		assert.strictEqual(describeComponentOutput('dynamic_list'), 'list of rows (JSON), one dict per row keyed by the item field label');
		assert.strictEqual(describeComponentOutput('check'), 'true / false (true when the Check passed)');
		assert.strictEqual(describeComponentOutput('python'), 'OUTPUT, or None when the script does not set it');
		assert.strictEqual(describeComponentOutput('switch'), 'true / false');
		assert.strictEqual(describeComponentOutput('multiselect'), 'list of the checked options (JSON list of text)');
		assert.ok(describeComponentOutput('git').length > 0, 'other types fall back to their registry description');
	});
});
