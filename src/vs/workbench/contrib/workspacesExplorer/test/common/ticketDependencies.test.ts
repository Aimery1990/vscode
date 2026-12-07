/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { parseDependsOn, parseDependsOnEntries, readDependsOn, setDependsOnLine } from '../../common/ticketDependencies.js';

const TICKET = [
	'# ANYAG-0132',
	'- **Ticket ID**: ANYAG-0132',
	'### Self Defined Data (If any)',
	'- **Self Defined Data Value**:',
	'  - **Test Type**: Manual',
	'  - **Result**: Not Run',
	'- **Status**: Todo',
	'### Link',
	'- **Link To**: None',
	'- **Linked By**: None',
	''
].join('\n');

suite('ticketDependencies (CI-59; CI-131: a record only)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Depends On line: parse, read, write next to Linked By', () => {
		assert.deepStrictEqual(parseDependsOn('anyag-0120, ANYAG-0122 ANYAG-0120'), ['ANYAG-0120', 'ANYAG-0122']);
		assert.deepStrictEqual(parseDependsOn('None'), []);
		assert.deepStrictEqual(parseDependsOn(undefined), []);
		// CI-130: an entry marked (Invalid) is no dependency
		assert.deepStrictEqual(parseDependsOn('ANYAG-0120 (Invalid), anyag-0122'), ['ANYAG-0122']);
		assert.deepStrictEqual(parseDependsOn('ANYAG-0120 (invalid)'), []);
		assert.deepStrictEqual(parseDependsOnEntries('ANYAG-0120 (Invalid), anyag-0122'), [{ id: 'ANYAG-0120', invalid: true }, { id: 'ANYAG-0122', invalid: false }]);
		assert.deepStrictEqual(readDependsOn(TICKET), []);
		const withDeps = setDependsOnLine(TICKET, ['ANYAG-0120', 'ANYAG-0122']);
		assert.ok(withDeps.includes('- **Linked By**: None\n- **Depends On**: ANYAG-0120, ANYAG-0122\n'));
		assert.deepStrictEqual(readDependsOn(withDeps), ['ANYAG-0120', 'ANYAG-0122']);
		assert.strictEqual(setDependsOnLine(withDeps, []).match(/Depends On/g)?.length, 1);
		assert.deepStrictEqual(readDependsOn(setDependsOnLine(withDeps, [])), []);
		// CI-131: a leftover "Update Status From Dependencies" line of an old ticket.md is simply ignored (kept as it is)
		const old = withDeps.replace('- **Depends On**: ANYAG-0120, ANYAG-0122\n', '- **Depends On**: ANYAG-0120, ANYAG-0122\n- **Update Status From Dependencies**: Off\n');
		assert.deepStrictEqual(readDependsOn(old), ['ANYAG-0120', 'ANYAG-0122']);
		assert.ok(setDependsOnLine(old, ['ANYAG-0122']).includes('- **Depends On**: ANYAG-0122\n- **Update Status From Dependencies**: Off\n'));
	});
});
