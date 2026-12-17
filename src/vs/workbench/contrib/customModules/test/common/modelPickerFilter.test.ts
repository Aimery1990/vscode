/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { filterModelPickerItems, moveModelPickerIndex } from '../../common/modelPickerFilter.js';

suite('UI-172 model picker list', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const models = Array.from({ length: 63 }, (_, i) => `qwen-model-${i}`).concat(['qwen4-max', 'deepseek-v4']);

	test('nothing typed: every model, in order, the current one marked (not only the current one)', () => {
		const items = filterModelPickerItems(models, '', 'qwen4-max');
		assert.strictEqual(items.length, 65);
		assert.deepStrictEqual(items.filter(i => i.current).map(i => i.id), ['qwen4-max']);
		assert.strictEqual(items[0].id, 'qwen-model-0');
		assert.ok(items.every(i => !i.custom));
	});

	test('a current model that is not in the list is shown first, marked', () => {
		const items = filterModelPickerItems(['a', 'b'], '', 'my-own-model');
		assert.deepStrictEqual(items.map(i => [i.id, !!i.current]), [['my-own-model', true], ['a', false], ['b', false]]);
	});

	test('typing filters (any case, contains); a name not in the list is offered first as typed', () => {
		const items = filterModelPickerItems(models, 'DEEP', 'qwen4-max');
		assert.deepStrictEqual(items.map(i => [i.id, !!i.custom]), [['DEEP', true], ['deepseek-v4', false]]);
		const exact = filterModelPickerItems(models, 'QWEN4-MAX ', 'qwen-model-1');
		assert.deepStrictEqual(exact.map(i => i.id), ['qwen4-max'], 'an exact match (any case) needs no "use what I typed" entry');
		const none = filterModelPickerItems(models, 'gpt-9', undefined);
		assert.deepStrictEqual(none, [{ id: 'gpt-9', custom: true }]);
	});

	test('empty list and duplicates', () => {
		assert.deepStrictEqual(filterModelPickerItems([], '', undefined), []);
		assert.deepStrictEqual(filterModelPickerItems(['a', 'a', ' ', 'b'], '', 'b').map(i => i.id), ['a', 'b']);
	});

	test('keyboard moves wrap around', () => {
		assert.strictEqual(moveModelPickerIndex(-1, 1, 3), 0);
		assert.strictEqual(moveModelPickerIndex(-1, -1, 3), 2);
		assert.strictEqual(moveModelPickerIndex(2, 1, 3), 0);
		assert.strictEqual(moveModelPickerIndex(0, -1, 3), 2);
		assert.strictEqual(moveModelPickerIndex(0, 1, 0), -1);
	});
});
