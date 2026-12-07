/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { appendRelationRef, filterTicketPickCandidates, ITicketPickSource, ticketPickCandidates, ticketPickGroupLabel, workspacePickCandidates } from '../../browser/ticketRelationEditor.js';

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

	test('UI-102: tickets of every workspace, the current one first, grouped by name and code; another workspace\'s ticket only when its bare ID names it alone', () => {
		const o = (id: string, path: string, x: Partial<ITicketPickSource> = {}): ITicketPickSource => ({ ...t(id, path, x), folderUri: URI.file(path === '/' ? '/other' : `/other/${path}`) });
		const third = (id: string, path: string): ITicketPickSource => ({ ...t(id, path), folderUri: URI.file(path === '/' ? '/third' : `/third/${path}`) });
		const workspaces = [
			{ name: 'Other', code: 'OTH', isCurrent: false, tickets: [o('OTH-0000', '/'), o('OTH-0001', 'OTH-0001', { title: 'Other plan' }), o('OTH-0002', 'OTH-0002', { removed: true }), o('DEMO-0001', 'DEMO-0001'), o('DUP-0001', 'DUP-0001')] },
			{ name: 'Demo', code: 'DEMO', isCurrent: true, tickets },
			{ name: 'Third', code: 'THR', isCurrent: false, tickets: [third('THR-0000', '/'), third('DUP-0001', 'DUP-0001'), third('THR-0001', 'THR-0001')] }
		];
		const c = workspacePickCandidates(workspaces, URI.file('/ws/DEMO-0003'), true);
		assert.deepStrictEqual(c.map(x => `${x.group}|${x.ref}`), [
			'Demo (DEMO)|DEMO-0001', 'Demo (DEMO)|DEMO-0001/DEMO-0010', 'Demo (DEMO)|DEMO-0003/DEMO-0010',
			'Other (OTH)|OTH-0001',
			'Third (THR)|THR-0001'
		], 'no workspace root, no Removed, not DEMO-0001 of Other (the current workspace has it), not DUP-0001 (in two workspaces)');
		assert.deepStrictEqual(c.map(x => !!x.otherWorkspace), [false, false, false, true, true]);
		assert.strictEqual(ticketPickGroupLabel({ name: 'DEMO', code: 'DEMO' }), 'DEMO');
		// search across all workspaces (also by workspace name)
		assert.deepStrictEqual(filterTicketPickCandidates(c, 'plan', '').shown.map(x => x.id), ['DEMO-0001', 'OTH-0001']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, 'third', '').shown.map(x => x.id), ['THR-0001']);
		assert.deepStrictEqual(filterTicketPickCandidates(c, '', 'OTH-0001, DEMO-0001').shown.map(x => x.id), ['DEMO-0010', 'DEMO-0010', 'THR-0001']);
	});
});
