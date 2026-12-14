/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { countNoun, formatBulkProgress, formatBulkResult } from '../../common/bulkActionReport.js';

suite('bulkActionReport (UI-136)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('progress line', () => {
		assert.strictEqual(formatBulkProgress('Deleting', 4, 12), 'Deleting 5 of 12...');
		assert.strictEqual(formatBulkProgress('Deleting', 20, 12), 'Deleting 12 of 12...');
		assert.strictEqual(countNoun(1, 'ticket'), '1 ticket');
		assert.strictEqual(countNoun(12, 'ticket'), '12 tickets');
	});

	test('all done: one info sentence', () => {
		assert.deepStrictEqual(formatBulkResult({ total: 12, doneVerb: 'Deleted', notDoneVerb: 'deleted', noun: 'ticket', failed: [] }), { severity: 'info', message: 'Deleted 12 tickets.' });
		assert.deepStrictEqual(formatBulkResult({ total: 3, doneVerb: 'Deleted', notDoneVerb: 'deleted', noun: 'item', failed: [], extra: '2 relation entries marked Invalid.' }).message, 'Deleted 3 items. 2 relation entries marked Invalid.');
	});

	test('failures: a plain sentence listing those not done, then the original errors', () => {
		const r = formatBulkResult({ total: 12, doneVerb: 'Deleted', notDoneVerb: 'deleted', noun: 'ticket', failed: [{ label: 'A-0005', error: 'EPERM: operation not permitted' }] });
		assert.deepStrictEqual(r, { severity: 'error', message: '1 of 12 tickets was not deleted: A-0005. Deleted 11 tickets. Original error (A-0005): EPERM: operation not permitted' });
		const r2 = formatBulkResult({ total: 2, doneVerb: 'Deleted', notDoneVerb: 'deleted', noun: 'ticket', failed: [{ label: 'A', error: 'x' }, { label: 'B', error: 'y' }] });
		assert.strictEqual(r2.message, '2 of 2 tickets were not deleted: A, B. Nothing was deleted. Original errors: A: x | B: y');
		const r3 = formatBulkResult({ total: 1, doneVerb: 'Deleted', notDoneVerb: 'deleted', noun: 'ticket', failed: [{ label: 'A', error: 'x' }] });
		assert.strictEqual(r3.message, 'A was not deleted. Original error (A): x');
	});

	test('done with a failed side step: a warning with the original error', () => {
		const r = formatBulkResult({ total: 4, doneVerb: 'Deleted', notDoneVerb: 'deleted', noun: 'ticket', failed: [], incomplete: [{ label: 'A', error: 'Link To B in C not marked Invalid (EACCES)' }] });
		assert.deepStrictEqual(r, { severity: 'warning', message: 'Deleted 4 tickets, but not every step finished for A. Original error (A): Link To B in C not marked Invalid (EACCES)' });
	});
});
