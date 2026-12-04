/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	computeTicketPath, isSameOrDescendantTicketPath, normalizeTicketPath, parentTicketPathOf, readTicketPath, setTicketPathLine
} from '../../common/ticketRelations.js';

const TICKET = [
	'# Fix login',
	'',
	'## Overview',
	'',
	'- **Workspace ID**: ANYAG-0000',
	'- **Ticket ID**: ANYAG-0329',
	'- **Ticket Type**: task',
	'',
	'- **Status**: Todo',
	'### Link',
	'- **Link To**: None',
	'- **Linked By**: None',
	''
].join('\n');

suite('ticketRelations: Ticket Path (CI-118f)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('computeTicketPath: relative segments, / for the root, undefined outside', () => {
		assert.strictEqual(computeTicketPath('/ws', '/ws/ANYAG-0001/ANYAG-0328/ANYAG-0329'), 'ANYAG-0001/ANYAG-0328/ANYAG-0329');
		assert.strictEqual(computeTicketPath('/ws/', '/ws'), '/');
		assert.strictEqual(computeTicketPath('/ws', '/ws/ANYAG-0001/'), 'ANYAG-0001');
		assert.strictEqual(computeTicketPath('/ws', '/ws2/ANYAG-0001'), undefined);
		assert.strictEqual(computeTicketPath('/ws', '/other'), undefined);
	});

	test('normalize / parent / descendant', () => {
		assert.strictEqual(normalizeTicketPath('/A/B/'), 'A/B');
		assert.strictEqual(normalizeTicketPath(''), '/');
		assert.strictEqual(normalizeTicketPath('.'), '/');
		assert.strictEqual(normalizeTicketPath('A\\B'), 'A/B');
		assert.strictEqual(parentTicketPathOf('A/B/C'), 'A/B');
		assert.strictEqual(parentTicketPathOf('A'), '/');
		assert.strictEqual(parentTicketPathOf('/'), undefined);
		assert.ok(isSameOrDescendantTicketPath('A/B/C', 'A/B'));
		assert.ok(isSameOrDescendantTicketPath('A/B', 'A/B'));
		assert.ok(!isSameOrDescendantTicketPath('A/BC', 'A/B'));
		assert.ok(isSameOrDescendantTicketPath('A', '/'));
	});

	test('setTicketPathLine: added after Ticket ID, replaced in place, read back', () => {
		const added = setTicketPathLine(TICKET, 'ANYAG-0001/ANYAG-0329');
		const lines = added.split('\n');
		assert.strictEqual(lines[lines.indexOf('- **Ticket ID**: ANYAG-0329') + 1], '- **Ticket Path**: ANYAG-0001/ANYAG-0329');
		assert.strictEqual(readTicketPath(added), 'ANYAG-0001/ANYAG-0329');
		const moved = setTicketPathLine(added, '/ANYAG-0002/ANYAG-0329/');
		assert.strictEqual(readTicketPath(moved), 'ANYAG-0002/ANYAG-0329');
		assert.strictEqual(moved.split('\n').filter(l => l.includes('Ticket Path')).length, 1);
		assert.strictEqual(readTicketPath(TICKET), undefined);
		assert.strictEqual(readTicketPath(setTicketPathLine('# WS\n\n## Overview\n', '')), '/');
	});
});
