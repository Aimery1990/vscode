/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildOutputDownloadJson, buildOutputDownloadObject, hasOutputDownloadData, outputDownloadFileName, outputDownloadValue } from '../../common/outputDownload.js';

suite('outputDownload (UI-02)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('outputDownloadValue keeps types; empty -> null', () => {
		assert.strictEqual(outputDownloadValue(undefined), null);
		assert.strictEqual(outputDownloadValue(null), null);
		assert.strictEqual(outputDownloadValue(''), null);
		assert.strictEqual(outputDownloadValue('   '), null);
		assert.strictEqual(outputDownloadValue(42), 42);
		assert.strictEqual(outputDownloadValue('42'), 42);
		assert.strictEqual(outputDownloadValue('-3.5e2'), -350);
		assert.strictEqual(outputDownloadValue(false), false);
		assert.strictEqual(outputDownloadValue('true'), true);
		assert.deepStrictEqual(outputDownloadValue('{"a": [1, 2]}'), { a: [1, 2] });
		assert.deepStrictEqual(outputDownloadValue('[1, "x"]'), [1, 'x']);
		assert.deepStrictEqual(outputDownloadValue({ ok: true }), { ok: true });
		assert.strictEqual(outputDownloadValue('hello world'), 'hello world');
		assert.strictEqual(outputDownloadValue('007'), '007');
		assert.strictEqual(outputDownloadValue('[not json'), '[not json');
		assert.strictEqual(outputDownloadValue(Number.NaN), null);
	});

	test('keys are the entry names in card order; values from the GET_OUTPUTS dictionary first', () => {
		const obj = buildOutputDownloadObject([
			{ key: 'Score', aliases: ['score_py'], shownText: '41' },
			{ key: 'Flags', shownText: '{"ok": false}' },
			{ key: 'Notes', shownText: 'hello' },
			{ key: 'Empty Field', shownText: '' }
		], { Score: 42, score_py: 42, Flags: { ok: true, items: [1, 2] }, Notes: 'hello', 'Empty Field': null, Other: 'not in this card' });
		assert.deepStrictEqual(Object.keys(obj), ['Score', 'Flags', 'Notes', 'Empty Field']);
		assert.deepStrictEqual(obj, { Score: 42, Flags: { ok: true, items: [1, 2] }, Notes: 'hello', 'Empty Field': null });
	});

	test('a value is found by an alias (field key / variable name) when the name is missing', () => {
		const obj = buildOutputDownloadObject([{ key: 'Job Urls', aliases: ['py_urls'], shownText: '' }], { py_urls: ['a', 'b'] });
		assert.deepStrictEqual(obj, { 'Job Urls': ['a', 'b'] });
	});

	test('falls back to the shown text (typed) when the dictionary has no value', () => {
		const obj = buildOutputDownloadObject([
			{ key: 'Count', shownText: '7' },
			{ key: 'Done', shownText: 'false' },
			{ key: 'Rows', shownText: '[\n  {"a": 1}\n]' },
			{ key: 'Text', shownText: 'plain' },
			{ key: 'Unset', shownText: '' }
		], null);
		assert.deepStrictEqual(obj, { Count: 7, Done: false, Rows: [{ a: 1 }], Text: 'plain', Unset: null });
		assert.deepStrictEqual(buildOutputDownloadObject([{ key: 'X', shownText: '5' }], { X: '' }), { X: 5 });
	});

	test('duplicate / empty names: first one wins, empty skipped', () => {
		assert.deepStrictEqual(buildOutputDownloadObject([{ key: 'A', shownText: '1' }, { key: 'A', shownText: '2' }, { key: '', shownText: '3' }]), { A: 1 });
	});

	test('JSON text is pretty-printed with a 2-space indent', () => {
		assert.strictEqual(buildOutputDownloadJson([{ key: 'a', shownText: '1' }, { key: 'b', shownText: '' }]), '{\n  "a": 1,\n  "b": null\n}');
	});

	test('file name and empty check', () => {
		assert.strictEqual(outputDownloadFileName('ANYAG-0049'), 'ANYAG-0049_output.json');
		assert.strictEqual(outputDownloadFileName('a/b c'), 'a_b_c_output.json');
		assert.strictEqual(outputDownloadFileName(''), 'ticket_output.json');
		assert.strictEqual(hasOutputDownloadData([{ shownText: '' }, { shownText: '  ' }]), false);
		assert.strictEqual(hasOutputDownloadData([{ shownText: '' }, { shownText: 'x' }]), true);
		assert.strictEqual(hasOutputDownloadData([]), false);
	});
});
