/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { appendRelationRef, filterTicketPickCandidates, ITicketPickSource, ticketPickCandidates } from '../../browser/ticketRelationEditor.js';

suite('Ticket relation editor picker (UI-99)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const t = (id: string, path: string, o: Partial<ITicketPickSource> = {}): ITicketPickSource => ({
		id, title: `Title of ${id}`, type: 'task', ticketPath: path, folderUri: URI.file(path === '/' ? '/ws' : `/ws/${path}`), removed: false, isWorkspaceRoot: path === '/', ...o
	});
	const tickets = [
		t('DEMO-0000', '/'),
		t('DEMO-0001', 'DEMO-0001', { title: 'Write the plan' }),
		t('DEMO-0002', 'DEMO-0002', { title: 'Old work', removed: true }),
		t('DEMO-0003', 'DEMO-0003', { title: 'Review the plan' }),
		t('DEMO-0010', 'DEMO-0001/DEMO-0010', { title: 'Child step' }),
		t('DEMO-0010', 'DEMO-0003/DEMO-0010', { title: 'Same ID, other folder' })
	];

	test('candidates: not the ticket itself, not the workspace root, not Removed', () => {
		const c = ticketPickCandidates(tickets, URI.file('/ws/DEMO-0003'), false);
		assert.deepStrictEqual(c.map(x => x.ticketPath), ['DEMO-0001', 'DEMO-0001/DEMO-0010', 'DEMO-0003/DEMO-0010']);
	});

	test('candidates: an ID used by two folders is offered by its Ticket Path when asked', () => {
		const c = ticketPickCandidates(tickets, undefined, true);
		assert.deepStrictEqual(c.map(x => x.ref), ['DEMO-0001', 'DEMO-0003', 'DEMO-0001/DEMO-0010', 'DEMO-0003/DEMO-0010']);
		assert.deepStrictEqual(ticketPickCandidates(tickets, undefined, false).map(x => x.ref), ['DEMO-0001', 'DEMO-0003', 'DEMO-0010', 'DEMO-0010']);
	});

	test('filter: by ID or title words, without the listed ones (valid or invalid entries)', () => {
		const c = ticketPickCandidates(tickets, undefined, true);
		assert.deepStrictEqual(filterTicketPickCandidates(c, 'plan', '').shown.map(x => x.id), ['DEMO-0001', 'DEMO-0003']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, 'review PLAN', '').shown.map(x => x.id), ['DEMO-0003']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, '0003', '').shown.map(x => x.ref), ['DEMO-0003', 'DEMO-0003/DEMO-0010']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, '', 'demo-0001, DEMO-0003 (Invalid), DEMO-0001/DEMO-0010').shown.map(x => x.ref), ['DEMO-0003/DEMO-0010']);
		const capped = filterTicketPickCandidates(c, '', '', 1);
		assert.deepStrictEqual([capped.shown.length, capped.more], [1, 3]);
	});

	test('append: at the end, once; empty and None lists start fresh; invalid markers stay', () => {
		assert.strictEqual(appendRelationRef('', 'DEMO-0001'), 'DEMO-0001');
		assert.strictEqual(appendRelationRef('None', 'DEMO-0001'), 'DEMO-0001');
		assert.strictEqual(appendRelationRef('DEMO-0002 (Invalid), DEMO-0003, ', 'DEMO-0001'), 'DEMO-0002 (Invalid), DEMO-0003, DEMO-0001');
		assert.strictEqual(appendRelationRef('DEMO-0001', 'demo-0001'), 'DEMO-0001');
		assert.strictEqual(appendRelationRef('DEMO-0001', 'DEMO-0003/DEMO-0010'), 'DEMO-0001, DEMO-0003/DEMO-0010');
	});
});
