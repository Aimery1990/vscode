/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mergeCustomValuesForSave, mergeRunWriteBack, parseTicketMdValues } from '../../common/ticketCustomValues.js';

suite('CI-109 ticket page save: merge with the file, never drop a run\'s result', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const py = (o: Record<string, unknown>) => JSON.stringify(o);

	test('parse: metadata and Self Defined Data values', () => {
		const md = [
			'# T-1', '', '## Overview', '', '- **Ticket ID**: T-1', '',
			'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:',
			'  - **Notes**: hello', '  - **Py Step**: {"code":"x","exitCode":0}', '',
			'- **Status**: Todo'
		].join('\n');
		const v = parseTicketMdValues(md);
		assert.deepStrictEqual(v.custom, { 'Notes': 'hello', 'Py Step': '{"code":"x","exitCode":0}' });
		assert.strictEqual(v.metadata['Status'], 'Todo');
		assert.strictEqual(v.metadata['Ticket ID'], 'T-1');
	});

	test('the cause: a run wrote Py Step after the page loaded; the page saves an edit of Notes: the run result survives', () => {
		const base = { 'Notes': 'a', 'Py Step': py({ code: 'c', exitCode: 1, output: 'fail' }) };
		const ours = { 'Notes': 'a (edited)', 'Py Step': base['Py Step'] };
		const theirs = { 'Notes': 'a', 'Py Step': py({ code: 'c', exitCode: 0, output: 'ok' }) };
		const m = mergeCustomValuesForSave(base, ours, theirs);
		assert.deepStrictEqual(m.values, { 'Notes': 'a (edited)', 'Py Step': theirs['Py Step'] });
		assert.deepStrictEqual(m.external, ['Py Step']);
		assert.deepStrictEqual(m.conflicts, []);
		// before CI-109 the page wrote `ours` as it was: the run's exit 0 went back to exit 1
	});

	test('same component changed on both sides: the page\'s edit (code) is reapplied on top of the run\'s result', () => {
		const base = { 'Py Step': py({ code: 'c1', exitCode: 1, output: 'fail' }) };
		const ours = { 'Py Step': py({ code: 'c2', exitCode: 1, output: 'fail' }) };
		const theirs = { 'Py Step': py({ code: 'c1', exitCode: 0, output: 'ok' }) };
		const m = mergeCustomValuesForSave(base, ours, theirs);
		assert.deepStrictEqual(JSON.parse(m.values['Py Step']), { code: 'c2', exitCode: 0, output: 'ok' });
		assert.deepStrictEqual(m.reapplied, ['Py Step']);
		assert.deepStrictEqual(m.conflicts, []);
	});

	test('same property changed on both sides: the run\'s value is kept and reported', () => {
		const base = { 'Py Step': py({ code: 'c1', output: 'old' }), 'Text': 'x' };
		const ours = { 'Py Step': py({ code: 'c1', output: 'cleared' }), 'Text': 'mine' };
		const theirs = { 'Py Step': py({ code: 'c1', output: 'run' }), 'Text': 'theirs' };
		const m = mergeCustomValuesForSave(base, ours, theirs);
		assert.deepStrictEqual(JSON.parse(m.values['Py Step']), { code: 'c1', output: 'run' });
		assert.strictEqual(m.values['Text'], 'theirs');
		assert.deepStrictEqual(m.conflicts, ['Py Step', 'Text']);
	});

	test('nothing changed in the file: the page\'s values are written exactly as before (incl. removals, renames)', () => {
		const base = { 'Old': '1', 'Keep': 'k' };
		const ours = { 'New': '1', 'Keep': 'k2' };
		const m = mergeCustomValuesForSave(base, ours, { ...base });
		assert.deepStrictEqual(m.values, ours);
		assert.deepStrictEqual([m.external, m.reapplied, m.conflicts], [[], [], []]);
		// no base (nothing loaded): written as is
		assert.deepStrictEqual(mergeCustomValuesForSave(undefined, ours, { 'X': 'y' }).values, ours);
	});

	test('a value only the file has (added by a run) is kept; a value the file dropped keeps the page\'s edit', () => {
		const m = mergeCustomValuesForSave({ 'A': '1' }, { 'A': '2' }, { 'A': '1', 'Run Output': 'r' });
		assert.deepStrictEqual(m.values, { 'A': '2', 'Run Output': 'r' });
		const d = mergeCustomValuesForSave({ 'A': '1' }, { 'A': '2' }, {});
		assert.deepStrictEqual(d.values, { 'A': '2' });
		assert.deepStrictEqual(d.reapplied, ['A']);
	});

	suite('CI-110 a run\'s write-back keeps page edits made during the run', () => {
		const fileAtStart = { 'Notes': 'n0', 'Py Step': py({ code: 'c', exitCode: 1, output: 'old' }), 'Old Card': 'archived' };
		// the run never had 'Old Card' (removed component, filtered out of the run)
		const runAtStart = { 'Notes': 'n0', 'Py Step': py({ code: 'c', exitCode: 1, output: 'old' }) };
		const runNow = { 'Notes': 'n0', 'Py Step': py({ code: 'c', exitCode: 0, output: 'new' }), 'Output': 'ok' };

		test('the cause: a page edit saved during the run survives the write-back; the run\'s results are written', () => {
			const fileNow = { ...fileAtStart, 'Notes': 'edited during the run' };
			const m = mergeRunWriteBack(fileAtStart, runAtStart, runNow, fileNow);
			assert.deepStrictEqual(m.values, { 'Notes': 'edited during the run', 'Py Step': runNow['Py Step'], 'Output': 'ok' });
			// before CI-110 the run wrote runNow as it was: Notes went back to 'n0'
		});

		test('same component changed on both sides: properties merged; a clash keeps the run\'s value', () => {
			const fileNow = { ...fileAtStart, 'Py Step': py({ code: 'c2', exitCode: 1, output: 'cleared by page' }) };
			const m = mergeRunWriteBack(fileAtStart, runAtStart, runNow, fileNow);
			assert.deepStrictEqual(JSON.parse(m.values['Py Step']), { code: 'c2', exitCode: 0, output: 'new' });
			assert.deepStrictEqual(m.conflicts, ['Py Step']);
			const t = mergeRunWriteBack({ 'T': 'a' }, { 'T': 'a' }, { 'T': 'run' }, { 'T': 'page' });
			assert.strictEqual(t.values['T'], 'run');
		});

		test('deleted components stay deleted: a value filtered out of the run, and a value removed during the run', () => {
			// unchanged file: 'Old Card' is dropped as before (the run never had it)
			assert.strictEqual(mergeRunWriteBack(fileAtStart, runAtStart, runNow, fileAtStart).values['Old Card'], undefined);
			// the page deleted the Py Step component during the run: its value is not brought back
			const fileNow: Record<string, string> = { 'Notes': 'n0', 'Old Card': 'archived' };
			const m = mergeRunWriteBack(fileAtStart, runAtStart, runNow, fileNow);
			assert.strictEqual(m.values['Py Step'], undefined);
			assert.strictEqual(m.values['Old Card'], undefined);
			assert.strictEqual(m.values['Notes'], 'n0');
		});

		test('nothing edited during the run: exactly the run\'s values (incl. non-text values as JSON)', () => {
			const m = mergeRunWriteBack(fileAtStart, runAtStart, { ...runNow, 'Obj': { a: 1 } }, fileAtStart);
			assert.deepStrictEqual(m.values, { 'Notes': 'n0', 'Py Step': runNow['Py Step'], 'Output': 'ok', 'Obj': '{"a":1}' });
		});
	});
});
