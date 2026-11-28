/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	combineFieldOutcomes, describeTicketFieldOutcome, fieldOutcomesFromEntries, fieldOutcomeSignature, firstOptionWithOutcome, hasRunOutcome,
	IRunOutcomeFieldLike, optionRunOutcome, readTicketFieldEntries, readTicketFieldOutcome, readTicketFieldOutcomes, runOutcomeFields
} from '../../common/fieldRunOutcome.js';

const OPTIONS = ['Not Run', 'Pass', 'Fail', 'Error', 'Inconc'];
const RESULT: IRunOutcomeFieldLike = { id: 'result', label: 'Result', type: 'select', options: OPTIONS, runOutcome: { success: ['Pass'], unsuccessful: ['Fail', 'Error', 'Inconc'] } };

const TICKET = [
	'# T-1',
	'- **Ticket Type**: Test Case',
	'- **Status**: In Progress',
	'### Self Defined Data (If any)',
	'- **Self Defined Data Value**:',
	'  - **Test Type**: Manual',
	'  - **Result**: "Error"',
	'  - **Notes**: the Result was Fail',
	''
].join('\n');

suite('fieldRunOutcome (UI-38, legacy runOutcome shape read through the UI-39 criteria)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('option outcome mapping: declared options only, case-insensitive, select fields only', () => {
		assert.strictEqual(optionRunOutcome(RESULT, 'Pass'), 'success');
		assert.strictEqual(optionRunOutcome(RESULT, ' pass '), 'success');
		assert.strictEqual(optionRunOutcome(RESULT, 'Fail'), 'unsuccessful');
		assert.strictEqual(optionRunOutcome(RESULT, '`Error`'), 'unsuccessful');
		assert.strictEqual(optionRunOutcome(RESULT, 'Inconc'), 'unsuccessful');
		assert.strictEqual(optionRunOutcome(RESULT, 'Not Run'), undefined);
		assert.strictEqual(optionRunOutcome(RESULT, ''), undefined);
		assert.strictEqual(optionRunOutcome(RESULT, undefined), undefined);
		// no declaration: names mean nothing
		const plain: IRunOutcomeFieldLike = { label: 'Result', type: 'select', options: OPTIONS };
		assert.strictEqual(optionRunOutcome(plain, 'Fail'), undefined);
		assert.ok(!hasRunOutcome(plain));
		assert.ok(hasRunOutcome(RESULT));
		// a multiselect never has outcomes; the legacy shape is read for select fields only
		assert.ok(!hasRunOutcome({ ...RESULT, type: 'multiselect' }));
		assert.deepStrictEqual(runOutcomeFields([plain, RESULT, { ...RESULT, type: 'text' }]), [RESULT]);
		// UI-39 criteria on a text field
		const out: IRunOutcomeFieldLike = { label: 'Output', type: 'text', successCriteria: { conditions: [{ op: 'contains', value: 'ok' }] } };
		assert.deepStrictEqual(runOutcomeFields([plain, out]), [out]);
		assert.strictEqual(optionRunOutcome(out, 'all OK'), 'success');
		assert.strictEqual(optionRunOutcome(out, 'failed'), 'unsuccessful');
		// any names work
		const verdict: IRunOutcomeFieldLike = { label: 'Verdict', type: 'select', options: ['Yes', 'No'], runOutcome: { success: ['Yes'], unsuccessful: 'No' } };
		assert.strictEqual(optionRunOutcome(verdict, 'No'), 'unsuccessful');
	});

	test('following parent: first value of an outcome', () => {
		assert.strictEqual(firstOptionWithOutcome(RESULT, 'success'), 'Pass');
		assert.strictEqual(firstOptionWithOutcome(RESULT, 'unsuccessful'), 'Fail');
		const criteria: IRunOutcomeFieldLike = { label: 'Result', type: 'select', options: OPTIONS, successCriteria: { values: ['Pass'], notJudged: ['Not Run'] } };
		assert.strictEqual(firstOptionWithOutcome(criteria, 'unsuccessful'), 'Fail');
		assert.strictEqual(firstOptionWithOutcome({ ...criteria, successCriteria: { values: ['Pass'] } }, 'unsuccessful'), 'Not Run');
		assert.strictEqual(firstOptionWithOutcome({ label: 'Out', type: 'text', successCriteria: { conditions: [{ op: 'equals', value: 'ok' }] } }, 'success'), undefined);
	});

	test('hint text', () => {
		assert.strictEqual(describeTicketFieldOutcome({ label: 'Result', value: 'Not Run' }), 'Result: Not Run — not judged');
		assert.strictEqual(describeTicketFieldOutcome({ label: 'Result', value: 'Pass', outcome: 'success' }), 'Result: Pass — successful run');
		assert.strictEqual(describeTicketFieldOutcome({ label: 'Result', value: 'Error', outcome: 'unsuccessful', reason: 'Result is Error; a run succeeds when Result is Pass' }), 'Result is Error; a run succeeds when Result is Pass');
	});

	test('reading a ticket: indented entries only, by the template\'s fields', () => {
		assert.deepStrictEqual(readTicketFieldOutcome(TICKET, [RESULT]), { label: 'Result', value: 'Error', outcome: 'unsuccessful', reason: 'Result is Error; a run succeeds when Result is Pass' });
		assert.strictEqual(readTicketFieldOutcome(TICKET, []), undefined, 'no declaration, no outcome');
		assert.strictEqual(readTicketFieldOutcome(TICKET, [{ label: 'Result', type: 'select', options: OPTIONS }]), undefined);
		assert.strictEqual(readTicketFieldOutcome('- **Result**: Fail\n', [RESULT]), undefined, 'top-level lines are not custom fields');
		assert.deepStrictEqual(readTicketFieldOutcome(TICKET.replace('"Error"', 'Not Run'), [RESULT]), { label: 'Result', value: 'Not Run' });
		// from the tree's cached entries: same answer
		const entries = readTicketFieldEntries(TICKET);
		assert.deepStrictEqual(entries.map(e => e.label), ['Test Type', 'Result', 'Notes']);
		assert.deepStrictEqual(fieldOutcomesFromEntries(entries, [RESULT]), readTicketFieldOutcomes(TICKET, [RESULT]));
		// stored under the field id when the label is missing
		assert.deepStrictEqual(readTicketFieldOutcome('  - **result**: Pass\n', [{ ...RESULT, label: undefined }]), { label: 'result', value: 'Pass', outcome: 'success' });
	});

	test('several declared fields: unsuccessful wins, then success; signature changes with any value', () => {
		const other: IRunOutcomeFieldLike = { label: 'Review', type: 'select', options: ['OK', 'Rejected'], runOutcome: { success: ['OK'], unsuccessful: ['Rejected'] } };
		const md = TICKET.replace('"Error"', 'Pass') + '  - **Review**: Rejected\n';
		const list = readTicketFieldOutcomes(md, [RESULT, other]);
		assert.deepStrictEqual(combineFieldOutcomes(list), { label: 'Review', value: 'Rejected', outcome: 'unsuccessful', reason: 'Review is Rejected; a run succeeds when Review is OK' });
		assert.deepStrictEqual(combineFieldOutcomes(list.slice(0, 1)), { label: 'Result', value: 'Pass', outcome: 'success' });
		assert.strictEqual(combineFieldOutcomes([]), undefined);
		assert.notStrictEqual(fieldOutcomeSignature(list), fieldOutcomeSignature(readTicketFieldOutcomes(md.replace('Rejected', 'OK'), [RESULT, other])));
		assert.strictEqual(fieldOutcomeSignature([]), '');
	});
});
