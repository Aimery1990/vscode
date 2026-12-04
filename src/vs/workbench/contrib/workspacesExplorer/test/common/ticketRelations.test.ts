/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	computeTicketPath, editRelationIds, findTicketRelationIssues, formatTicketRelationReport, ITicketRelationSnapshot, planRelationFixes, isSameOrDescendantTicketPath, normalizeTicketPath, parentTicketPathOf, parseTicketIdList, readRelationIds,
	readTicketPath, removeIdsFromRelations, setRelationLine, setTicketPathLine, ticketIdOfRef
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

suite('ticketRelations: Link To / Linked By / Depends On lines (CI-118a)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parse / read: None, separators, duplicates, Depends On upper case', () => {
		assert.deepStrictEqual(parseTicketIdList('None'), []);
		assert.deepStrictEqual(parseTicketIdList('A-1, a-1; B-2\nC-3'), ['A-1', 'B-2', 'C-3']);
		assert.strictEqual(ticketIdOfRef('/ANYAG-0001/ANYAG-0003'), 'ANYAG-0003');
		const t = setRelationLine(TICKET, 'Depends On', ['anyag-0007']);
		assert.deepStrictEqual(readRelationIds(t, 'Depends On'), ['ANYAG-0007']);
	});

	test('removeIdsFromRelations: every field, case-insensitive, reports the changed fields', () => {
		let t = setRelationLine(TICKET, 'Link To', ['ANYAG-0001', 'ANYAG-0002']);
		t = setRelationLine(t, 'Linked By', ['anyag-0002']);
		t = setRelationLine(t, 'Depends On', ['ANYAG-0002', 'ANYAG-0005']);
		const r = removeIdsFromRelations(t, ['ANYAG-0002']);
		assert.deepStrictEqual(r.fields, ['Link To', 'Linked By', 'Depends On']);
		assert.deepStrictEqual([readRelationIds(r.text, 'Link To'), readRelationIds(r.text, 'Linked By'), readRelationIds(r.text, 'Depends On')], [['ANYAG-0001'], [], ['ANYAG-0005']]);
		assert.ok(r.text.includes('- **Linked By**: None'));
		assert.deepStrictEqual(removeIdsFromRelations(TICKET, ['ANYAG-0002']), { text: TICKET, fields: [] }, 'nothing to remove: unchanged');
	});

	test('setRelationLine: a missing line is created next to the other relation lines, else a Link section', () => {
		const noLinks = TICKET.replace('- **Link To**: None\n', '').replace('- **Linked By**: None\n', '');
		const withLinkTo = setRelationLine(noLinks, 'Link To', ['ANYAG-0001']);
		assert.ok(/### Link\n- \*\*Link To\*\*: ANYAG-0001/.test(withLinkTo), withLinkTo);
		const withLinkedBy = setRelationLine(withLinkTo, 'Linked By', ['ANYAG-0003']);
		assert.ok(/- \*\*Link To\*\*: ANYAG-0001\n- \*\*Linked By\*\*: ANYAG-0003/.test(withLinkedBy), withLinkedBy);
		const bare = setRelationLine('# X\n\n- **Ticket ID**: X-1\n- **Status**: Todo\n', 'Linked By', ['X-2']);
		assert.ok(/### Link\n- \*\*Linked By\*\*: X-2\n$/.test(bare), bare);
	});

	test('editRelationIds: add / remove / set; a missing line is written even when the list stays empty', () => {
		const a = editRelationIds(TICKET, 'Link To', { add: ['ANYAG-0001', 'anyag-0001'] });
		assert.deepStrictEqual([a.changed, a.after], [true, ['ANYAG-0001']]);
		const s2 = editRelationIds(a.text, 'Link To', { set: ['ANYAG-0002'] });
		assert.deepStrictEqual([s2.before, s2.after], [['ANYAG-0001'], ['ANYAG-0002']]);
		const same = editRelationIds(s2.text, 'Link To', { remove: ['ANYAG-0009'] });
		assert.strictEqual(same.changed, false);
		assert.strictEqual(same.text, s2.text);
		const created = editRelationIds(TICKET, 'Depends On', { set: [] });
		assert.ok(created.text.includes('- **Depends On**: None'));
	});
});

suite('ticketRelations: relation check (CI-118d)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const snap = (id: string, path: string, o: Partial<ITicketRelationSnapshot> = {}): ITicketRelationSnapshot => ({
		id, ticketPath: path, recordedPath: path, removed: false, isWorkspaceRoot: path === '/', linkTo: [], linkedBy: [], dependsOn: [], ...o
	});

	test('finds dangling / Removed targets, one-sided links both ways, Ticket Path problems, duplicate IDs', () => {
		const tickets = [
			snap('W-0000', '/'),
			snap('W-0001', 'W-0001', { linkTo: ['W-0002', 'W-0003'], dependsOn: ['W-0099'] }),
			snap('W-0002', 'W-0002', { linkedBy: [] }),
			snap('W-0003', 'W-0003', { removed: true, recordedPath: undefined }),
			snap('W-0004', 'W-0001/W-0004', { linkedBy: ['W-0002'], recordedPath: 'W-0004' }),
			snap('W-0005', 'W-0005', { linkTo: ['W-0006'] }),
			snap('W-0006', 'W-0006', { linkedBy: ['W-0005'] }),
			snap('W-0007', 'A/W-0007'), snap('W-0007', 'B/W-0007')
		];
		const issues = findTicketRelationIssues(tickets);
		const keys = issues.map(i => `${i.ticket_id}|${i.field}|${i.value}|${i.problem}`).sort();
		assert.deepStrictEqual(keys, [
			'W-0001|Depends On|W-0099|missing_target',
			'W-0001|Link To|W-0002|one_sided',
			'W-0001|Link To|W-0003|removed_target',
			'W-0003|Ticket Path|(missing)|missing_ticket_path',
			'W-0004|Linked By|W-0002|one_sided',
			'W-0004|Ticket Path|W-0004|wrong_ticket_path',
			'W-0007|Ticket ID|W-0007|duplicate_ticket_id'
		]);
		const fixes = planRelationFixes(issues, tickets);
		const byPath = (p: string) => fixes.find(f => f.ticket_path === p);
		assert.deepStrictEqual(byPath('W-0001')?.remove, { 'Link To': ['W-0003'], 'Depends On': ['W-0099'] });
		assert.deepStrictEqual(byPath('W-0002')?.add, { 'Linked By': ['W-0001'] }, 'the one-sided Link To gets its Linked By back');
		assert.deepStrictEqual([byPath('W-0001/W-0004')?.remove, byPath('W-0001/W-0004')?.ticketPath], [{ 'Linked By': ['W-0002'] }, 'W-0001/W-0004']);
		assert.strictEqual(byPath('W-0003')?.ticketPath, 'W-0003');
		assert.ok(!fixes.some(f => f.ticket_id === 'W-0007'), 'duplicate IDs are not fixed');
		const text = formatTicketRelationReport('WS', tickets.length, issues, 2);
		assert.ok(text.startsWith('7 issue(s) in 9 ticket(s) of WS:\n'));
		assert.ok(text.endsWith('...and 5 more'));
		assert.strictEqual(formatTicketRelationReport('WS', 3, []), 'No relation issues in 3 ticket(s) of WS.');
	});
});
