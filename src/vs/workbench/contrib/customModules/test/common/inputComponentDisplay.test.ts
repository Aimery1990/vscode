/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { accInputSettingsTitle, accInputTypeLabel, dateKindOf, formatCount, fromNativeDateValue, isAccInputComponentType, joinRangeValue, nativeDateInputType, parseMultiselectValue, serializeMultiselectValue, splitRangeValue, toNativeDateValue } from '../../common/inputComponentDisplay.js';

suite('inputComponentDisplay (UI-80)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('type labels and settings titles', () => {
		assert.strictEqual(accInputTypeLabel('select'), 'Dropdown');
		assert.strictEqual(accInputTypeLabel('multiselect'), 'Checkboxes');
		assert.strictEqual(accInputTypeLabel('dynamic_list'), 'Container');
		assert.strictEqual(accInputTypeLabel('parameters'), 'Inputs');
		assert.strictEqual(accInputTypeLabel('something_new'), 'Something new');
		assert.strictEqual(accInputSettingsTitle('datetime_range'), 'Date & time range component settings');
		assert.ok(isAccInputComponentType('Text') && isAccInputComponentType('output') && !isAccInputComponentType('prompt') && !isAccInputComponentType(undefined));
		assert.strictEqual(formatCount(1, 'option'), '1 option');
		assert.strictEqual(formatCount(3, 'entry', 'entries'), '3 entries');
	});

	test('date kinds and native input values (invalid values are reported, not guessed)', () => {
		assert.strictEqual(dateKindOf('date_range'), 'date');
		assert.strictEqual(dateKindOf('time'), 'time');
		assert.strictEqual(dateKindOf('datetime_range'), 'datetime');
		assert.strictEqual(dateKindOf('text'), undefined);
		assert.strictEqual(nativeDateInputType('datetime'), 'datetime-local');
		assert.strictEqual(toNativeDateValue('date', '2026-12-02'), '2026-12-02');
		assert.strictEqual(toNativeDateValue('date', '2026-02-30'), undefined);
		assert.strictEqual(toNativeDateValue('date', 'next week'), undefined);
		assert.strictEqual(toNativeDateValue('date', ''), '');
		assert.strictEqual(toNativeDateValue('time', '9:05'), '09:05');
		assert.strictEqual(toNativeDateValue('time', '24:00'), undefined);
		assert.strictEqual(toNativeDateValue('datetime', '2026-12-02 09:00'), '2026-12-02T09:00');
		assert.strictEqual(toNativeDateValue('datetime', '2026-12-02T18:30:15'), '2026-12-02T18:30:15');
		assert.strictEqual(toNativeDateValue('datetime', '2026-12-02'), undefined);
	});

	test('stored date & time keeps the separator of the previous value', () => {
		assert.strictEqual(fromNativeDateValue('datetime', '2026-12-03T10:00', '2026-12-02 09:00'), '2026-12-03 10:00');
		assert.strictEqual(fromNativeDateValue('datetime', '2026-12-03T10:00', '2026-12-02T09:00'), '2026-12-03T10:00');
		assert.strictEqual(fromNativeDateValue('datetime', '2026-12-03T10:00'), '2026-12-03T10:00');
		assert.strictEqual(fromNativeDateValue('date', '2026-12-03'), '2026-12-03');
	});

	test('ranges', () => {
		assert.deepStrictEqual(splitRangeValue('2026-12-01 ~ 2026-12-05'), ['2026-12-01', '2026-12-05']);
		assert.deepStrictEqual(splitRangeValue('09:00~18:00'), ['09:00', '18:00']);
		assert.deepStrictEqual(splitRangeValue('None'), ['', '']);
		assert.deepStrictEqual(splitRangeValue('2026-12-01'), ['2026-12-01', '']);
		assert.strictEqual(joinRangeValue('09:00', '18:00'), '09:00 ~ 18:00');
		assert.strictEqual(joinRangeValue('', ''), '');
	});

	test('multiselect values keep their stored format', () => {
		assert.deepStrictEqual(parseMultiselectValue('["a", "b"]'), ['a', 'b']);
		assert.deepStrictEqual(parseMultiselectValue('a, b ,c'), ['a', 'b', 'c']);
		assert.deepStrictEqual(parseMultiselectValue('None'), []);
		assert.deepStrictEqual(parseMultiselectValue(['x', 2]), ['x', '2']);
		assert.strictEqual(serializeMultiselectValue(['a', 'c'], '["a"]'), '["a","c"]');
		assert.strictEqual(serializeMultiselectValue(['a', 'c'], 'a'), 'a, c');
		assert.strictEqual(serializeMultiselectValue([], ''), '');
	});
});
