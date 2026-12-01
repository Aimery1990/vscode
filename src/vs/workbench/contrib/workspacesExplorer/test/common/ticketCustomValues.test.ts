/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mergeCustomValuesForSave, parseTicketMdValues } from '../../common/ticketCustomValues.js';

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
});
