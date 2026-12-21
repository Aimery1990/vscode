/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { orderProviderCards, restoredScrollTop, selectedProviderCard, selectionAfterDelete } from '../../common/providerCardOrder.js';

suite('UI-189 provider card order and scroll restore', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const p = (id: string, isEnabled?: boolean) => ({ id, isEnabled });
	const ids = (list: readonly { id: string }[]) => list.map(x => x.id).join(',');

	test('on open: enabled first in saved order, disabled last in saved order', () => {
		const list = [p('kimi', false), p('gemini'), p('gpu', true), p('old', false), p('qwen')];
		assert.strictEqual(ids(orderProviderCards(list)), 'gemini,gpu,qwen,kimi,old');
	});

	test('isEnabled undefined counts as enabled', () => {
		assert.strictEqual(ids(orderProviderCards([p('a', false), p('b', undefined)])), 'b,a');
	});

	test('empty list and all disabled', () => {
		assert.deepStrictEqual(orderProviderCards([]), []);
		assert.strictEqual(ids(orderProviderCards([p('a', false), p('b', false)])), 'a,b');
	});

	test('while open: a card disabled mid-session keeps its place', () => {
		const shown = ['gemini', 'gpu', 'qwen', 'kimi'];
		const now = [p('kimi', false), p('gemini', false), p('gpu'), p('qwen')];
		assert.strictEqual(ids(orderProviderCards(now, shown)), 'gemini,gpu,qwen,kimi');
	});

	test('while open: a card enabled mid-session keeps its place; next open moves it up', () => {
		const shown = ['gemini', 'qwen', 'kimi'];
		const now = [p('kimi', true), p('gemini'), p('qwen')];
		assert.strictEqual(ids(orderProviderCards(now, shown)), 'gemini,qwen,kimi');
		assert.strictEqual(ids(orderProviderCards(now)), 'kimi,gemini,qwen');
	});

	test('while open: a new key goes after the last enabled card, a deleted one is dropped', () => {
		const shown = ['gemini', 'gpu', 'kimi'];
		const now = [p('kimi', false), p('gpu'), p('new1'), p('new2', false)];
		assert.strictEqual(ids(orderProviderCards(now, shown)), 'gpu,new1,new2,kimi');
	});

	test('while open: new key when every known card is disabled goes first', () => {
		assert.strictEqual(ids(orderProviderCards([p('a', false), p('n')], ['a'])), 'n,a');
	});

	test('duplicate ids in the kept order are ignored', () => {
		assert.strictEqual(ids(orderProviderCards([p('a'), p('b')], ['b', 'b', 'a'])), 'b,a');
	});

	test('restoredScrollTop keeps the anchor in place, clamped', () => {
		assert.strictEqual(restoredScrollTop(900, undefined, undefined, 2000), 900);
		assert.strictEqual(restoredScrollTop(900, 1200, 1200, 2000), 900);
		assert.strictEqual(restoredScrollTop(900, 1200, 1250, 2000), 950);
		assert.strictEqual(restoredScrollTop(900, 1200, 1250, 920), 920);
		assert.strictEqual(restoredScrollTop(10, 300, 100, 2000), 0);
		assert.strictEqual(restoredScrollTop(10, undefined, undefined, -5), 0);
	});

	test('selectedProviderCard: the stored card while it exists, else the first', () => {
		assert.strictEqual(selectedProviderCard(['a', 'b', 'c'], 'b'), 'b');
		assert.strictEqual(selectedProviderCard(['a', 'b', 'c'], 'gone'), 'a');
		assert.strictEqual(selectedProviderCard(['a', 'b'], undefined), 'a');
		assert.strictEqual(selectedProviderCard([], 'a'), undefined);
	});

	test('selectionAfterDelete: the next card, else the one before, else none', () => {
		assert.strictEqual(selectionAfterDelete(['a', 'b', 'c'], 'a'), 'b');
		assert.strictEqual(selectionAfterDelete(['a', 'b', 'c'], 'b'), 'c');
		assert.strictEqual(selectionAfterDelete(['a', 'b', 'c'], 'c'), 'b');
		assert.strictEqual(selectionAfterDelete(['a'], 'a'), undefined);
		assert.strictEqual(selectionAfterDelete(['a', 'b'], 'x'), 'a');
	});
});
