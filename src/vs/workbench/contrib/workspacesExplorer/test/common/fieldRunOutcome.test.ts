/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	combineFieldOutcomes, describeFieldRunOutcome, describeTicketFieldOutcome, fieldOutcomesFromEntries, fieldOutcomeSignature, firstOptionWithOutcome, hasRunOutcome,
	IRunOutcomeFieldLike, nextRunOutcome, normalizeRunOutcomeDeclaration, optionRunOutcome, pruneRunOutcome, readTicketFieldEntries, readTicketFieldOutcome,
	readTicketFieldOutcomes, runOutcomeFields, setOptionRunOutcome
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

suite('fieldRunOutcome (UI-38)', () => {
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
		// a multiselect / text field never has outcomes
		assert.ok(!hasRunOutcome({ ...RESULT, type: 'multiselect' }));
		assert.deepStrictEqual(runOutcomeFields([plain, RESULT, { ...RESULT, type: 'text' }]), [RESULT]);
		// any names work
		const verdict: IRunOutcomeFieldLike = { label: 'Verdict', type: 'select', options: ['Yes', 'No'], runOutcome: { success: ['Yes'], unsuccessful: 'No' } };
		assert.strictEqual(optionRunOutcome(verdict, 'No'), 'unsuccessful');
	});

	test('declaration normalization', () => {
		assert.strictEqual(normalizeRunOutcomeDeclaration(undefined), undefined);
		assert.strictEqual(normalizeRunOutcomeDeclaration([]), undefined);
		assert.strictEqual(normalizeRunOutcomeDeclaration({}), undefined);
		assert.strictEqual(normalizeRunOutcomeDeclaration({ success: [], unsuccessful: '' }), undefined);
		assert.deepStrictEqual(normalizeRunOutcomeDeclaration({ success: ['Pass', 'pass', ' '], unsuccessful: 'Fail, Pass' }), { success: ['Pass'], unsuccessful: ['Fail'] });
	});

	test('editing: set / cycle / prune keeps option order and only current options', () => {
		const field: { -readonly [K in keyof IRunOutcomeFieldLike]: IRunOutcomeFieldLike[K] } = { label: 'Result', type: 'select', options: [...OPTIONS] };
		field.runOutcome = setOptionRunOutcome(field, 'Fail', 'unsuccessful');
		field.runOutcome = setOptionRunOutcome(field, 'Pass', 'success');
		field.runOutcome = setOptionRunOutcome(field, 'Error', 'unsuccessful');
		assert.deepStrictEqual(field.runOutcome, { success: ['Pass'], unsuccessful: ['Fail', 'Error'] });
		field.runOutcome = setOptionRunOutcome(field, 'Fail', undefined);
		assert.deepStrictEqual(field.runOutcome, { success: ['Pass'], unsuccessful: ['Error'] });
		field.options = ['Not Run', 'Fail', 'Error'];
		assert.deepStrictEqual(pruneRunOutcome(field), { unsuccessful: ['Error'] });
		field.options = ['Not Run'];
		assert.strictEqual(pruneRunOutcome(field), undefined, 'nothing left: the property is removed');
		assert.strictEqual(nextRunOutcome(undefined), 'success');
		assert.strictEqual(nextRunOutcome('success'), 'unsuccessful');
		assert.strictEqual(nextRunOutcome('unsuccessful'), undefined);
		assert.strictEqual(firstOptionWithOutcome(RESULT, 'success'), 'Pass');
		assert.strictEqual(firstOptionWithOutcome(RESULT, 'unsuccessful'), 'Fail');
	});

	test('hint text', () => {
		assert.strictEqual(describeFieldRunOutcome(RESULT), 'Pass = successful run; Fail, Error, Inconc = unsuccessful run → status per After-run settings');
		assert.strictEqual(describeFieldRunOutcome({ label: 'Result', type: 'select', options: OPTIONS }), undefined);
		assert.strictEqual(describeTicketFieldOutcome({ label: 'Result', value: 'Not Run' }), 'Result: Not Run — no run outcome');
		assert.strictEqual(describeTicketFieldOutcome({ label: 'Result', value: 'Pass', outcome: 'success' }), 'Result: Pass — successful run');
	});

	test('reading a ticket: indented entries only, by the template\'s fields', () => {
		assert.deepStrictEqual(readTicketFieldOutcome(TICKET, [RESULT]), { label: 'Result', value: 'Error', outcome: 'unsuccessful' });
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
		assert.deepStrictEqual(combineFieldOutcomes(list), { label: 'Review', value: 'Rejected', outcome: 'unsuccessful' });
		assert.deepStrictEqual(combineFieldOutcomes(list.slice(0, 1)), { label: 'Result', value: 'Pass', outcome: 'success' });
		assert.strictEqual(combineFieldOutcomes([]), undefined);
		assert.notStrictEqual(fieldOutcomeSignature(list), fieldOutcomeSignature(readTicketFieldOutcomes(md.replace('Rejected', 'OK'), [RESULT, other])));
		assert.strictEqual(fieldOutcomeSignature([]), '');
	});
});
