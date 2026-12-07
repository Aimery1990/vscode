/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { findWaitCycles, findWaitPath, hiddenPickTicketsLine, IWaitEdge, mutualLinkProblem, waitCycleProblem } from '../../common/ticketWaitGraph.js';
import {
	computeTicketPath, editRelationIds, findTicketRelationIssues, formatRelationEntries, markIdsInvalidInRelations, parseTicketRelationEntries, readInvalidRelationIds, readRelationEntries, formatBatchMoveProblems, formatTicketRelationReport, IBatchMoveItem, planBatchTicketMove, ITicketRelationSnapshot, planRelationFixes, isSameOrDescendantTicketPath, normalizeTicketPath, parentTicketPathOf, parseTicketIdList, readRelationIds,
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

suite('ticketRelations: invalid entries (CI-130)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parse: the (Invalid) marker, case and spacing tolerant; valid wins over an invalid duplicate; parseTicketIdList is valid only', () => {
		assert.deepStrictEqual(parseTicketRelationEntries('A-1, B-2 (Invalid); c-3 (invalid)\nD-4(INVALID), None'), [
			{ id: 'A-1', invalid: false }, { id: 'B-2', invalid: true }, { id: 'c-3', invalid: true }, { id: 'D-4', invalid: true }
		]);
		assert.deepStrictEqual(parseTicketRelationEntries('B-2 (Invalid), b-2'), [{ id: 'B-2', invalid: false }]);
		assert.deepStrictEqual(parseTicketIdList('A-1, B-2 (Invalid)'), ['A-1']);
		assert.strictEqual(formatRelationEntries([{ id: 'A-1', invalid: false }, { id: 'B-2', invalid: true }]), 'A-1, B-2 (Invalid)');
		assert.strictEqual(formatRelationEntries([]), 'None');
	});

	test('read: readRelationIds gives valid IDs only, readRelationEntries / readInvalidRelationIds the rest', () => {
		const t = TICKET.replace('- **Linked By**: None', '- **Linked By**: ANYAG-0001, ANYAG-0002 (Invalid)') + '- **Depends On**: anyag-0003 (Invalid), ANYAG-0004\n';
		assert.deepStrictEqual(readRelationIds(t, 'Linked By'), ['ANYAG-0001']);
		assert.deepStrictEqual(readInvalidRelationIds(t, 'Linked By'), ['ANYAG-0002']);
		assert.deepStrictEqual(readRelationEntries(t, 'Depends On'), [{ id: 'ANYAG-0003', invalid: true }, { id: 'ANYAG-0004', invalid: false }]);
		assert.deepStrictEqual(readRelationIds(t, 'Depends On'), ['ANYAG-0004']);
	});

	test('markIdsInvalidInRelations: every field, ID and order kept, idempotent', () => {
		let t = setRelationLine(TICKET, 'Link To', ['ANYAG-0001', 'ANYAG-0002']);
		t = setRelationLine(t, 'Linked By', ['anyag-0002']);
		t = setRelationLine(t, 'Depends On', ['ANYAG-0002', 'ANYAG-0005']);
		const r = markIdsInvalidInRelations(t, ['ANYAG-0002']);
		assert.deepStrictEqual(r.marked, [{ field: 'Link To', id: 'ANYAG-0002' }, { field: 'Linked By', id: 'anyag-0002' }, { field: 'Depends On', id: 'ANYAG-0002' }]);
		assert.ok(r.text.includes('- **Link To**: ANYAG-0001, ANYAG-0002 (Invalid)'), r.text);
		assert.ok(r.text.includes('- **Linked By**: anyag-0002 (Invalid)'));
		assert.ok(r.text.includes('- **Depends On**: ANYAG-0002 (Invalid), ANYAG-0005'));
		const again = markIdsInvalidInRelations(r.text, ['ANYAG-0002']);
		assert.deepStrictEqual(again, { text: r.text, marked: [] }, 'already invalid: unchanged');
		assert.deepStrictEqual(markIdsInvalidInRelations(TICKET, ['ANYAG-0002']), { text: TICKET, marked: [] });
	});

	test('editRelationIds keeps invalid entries: add revalidates in place, set keeps unnamed ones, remove drops them unless keepInvalid', () => {
		const t = TICKET.replace('- **Link To**: None', '- **Link To**: A-1, B-2 (Invalid), C-3 (Invalid)');
		const add = editRelationIds(t, 'Link To', { add: ['b-2', 'D-4'] });
		assert.ok(add.text.includes('- **Link To**: A-1, b-2, C-3 (Invalid), D-4'), add.text);
		assert.deepStrictEqual([add.before, add.after, add.invalidBefore, add.invalidAfter], [['A-1'], ['A-1', 'b-2', 'D-4'], ['B-2', 'C-3'], ['C-3']]);
		const set = editRelationIds(t, 'Link To', { set: ['E-5'] });
		assert.ok(set.text.includes('- **Link To**: E-5, B-2 (Invalid), C-3 (Invalid)'), set.text);
		const rem = editRelationIds(t, 'Link To', { remove: ['B-2'] });
		assert.ok(rem.text.includes('- **Link To**: A-1, C-3 (Invalid)'), rem.text);
		assert.deepStrictEqual([rem.changed, rem.before, rem.after], [true, ['A-1'], ['A-1']]);
		const kept = editRelationIds(t, 'Link To', { remove: ['B-2'], keepInvalid: true });
		assert.deepStrictEqual([kept.changed, kept.text], [false, t]);
		assert.deepStrictEqual(removeIdsFromRelations(t, ['C-3']).fields, ['Link To'], 'removeIdsFromRelations drops invalid entries too');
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

suite('ticketRelations: batch move plan (UI-92)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const t = (ticketPath: string, extra: Partial<IBatchMoveItem> = {}): IBatchMoveItem => {
		const name = ticketPath.split('/').pop()!;
		return { ref: ticketPath, ticketId: name, ticketPath, folderName: name, ...extra };
	};
	const reasons = (plan: { problems: readonly { ticket: string; problem: string }[] }) => plan.problems.map(p => `${p.ticket}: ${p.problem}`);

	test('valid batch: every ticket planned in order, no problems', () => {
		const plan = planBatchTicketMove([t('A-0001'), t('A-0002'), t('A-0003')], 'A-0009', ['.agents', 'A-0010'], 'A-0009');
		assert.deepStrictEqual(plan.moves.map(m => m.ticketId), ['A-0001', 'A-0002', 'A-0003']);
		assert.deepStrictEqual(plan.problems, []);
		assert.deepStrictEqual(plan.carried, []);
	});

	test('a selected descendant travels with its top-most selected ancestor; duplicates collapse', () => {
		const plan = planBatchTicketMove([t('A-0001/A-0011/A-0111'), t('A-0001'), t('A-0001/A-0011'), t('A-0001'), t('A-0002')], '/', ['A-0003'], 'the workspace root');
		assert.deepStrictEqual(plan.moves.map(m => m.ticketId), ['A-0001', 'A-0002']);
		assert.deepStrictEqual(plan.carried.map(c => `${c.item.ticketId}>${c.under.ticketId}`), ['A-0111>A-0001', 'A-0011>A-0001']);
		// the top-most ones are under the root already
		assert.deepStrictEqual(reasons(plan), ['A-0001: already directly under the workspace root', 'A-0002: already directly under the workspace root']);
		const plan2 = planBatchTicketMove([t('A-0001/A-0011'), t('A-0001'), t('A-0001/A-0011/A-0111'), t('A-0002')], 'A-0005', [], 'A-0005');
		assert.deepStrictEqual(plan2.moves.map(m => m.ticketId), ['A-0001', 'A-0002']);
		assert.deepStrictEqual(plan2.carried.map(c => `${c.item.ticketId}>${c.under.ticketId}`), ['A-0011>A-0001', 'A-0111>A-0001']);
		assert.deepStrictEqual(plan2.problems, []);
	});

	test('target inside a selected ticket (or a selected ticket itself) refuses that ticket', () => {
		const plan = planBatchTicketMove([t('A-0001'), t('A-0002')], 'A-0001/A-0011', [], 'A-0011');
		assert.deepStrictEqual(reasons(plan), ['A-0001: the target A-0011 is inside this ticket']);
		const self = planBatchTicketMove([t('A-0001'), t('A-0002')], 'A-0002', [], 'A-0002');
		assert.deepStrictEqual(reasons(self), ['A-0002: the target is this ticket itself']);
	});

	test('name collisions: a folder under the target (case-insensitive) and two selected tickets with one folder name', () => {
		const plan = planBatchTicketMove([t('A-0001'), t('A-0002/Notes'), t('A-0003/notes')], 'A-0009', ['a-0001'], 'A-0009');
		assert.deepStrictEqual(reasons(plan), [
			`A-0001: A-0009 already has a folder named 'A-0001'`,
			`Notes: another selected ticket (notes) has the same folder name 'Notes'`,
			`notes: another selected ticket (Notes) has the same folder name 'notes'`
		]);
	});

	test('not a ticket, another workspace, the workspace root, a missing target, an empty selection', () => {
		const plan = planBatchTicketMove([
			{ ref: 'docs', folderName: 'docs' },
			{ ref: '/other/B-0001', folderName: 'B-0001', problem: 'in another workspace' },
			t('/', { ticketId: 'A-0000', isWorkspaceRoot: true }),
			t('A-0001')
		], undefined, [], 'A-0777');
		assert.deepStrictEqual(reasons(plan), [
			'(target): the target is not a ticket of this workspace (missing or no ticket.md)',
			'docs: not a ticket of this workspace',
			'/other/B-0001: in another workspace',
			'A-0000: the workspace root ticket cannot be moved'
		]);
		assert.deepStrictEqual(reasons(planBatchTicketMove([], '/', [])), ['(none): no ticket selected']);
	});

	test('problems format one line per ticket with its path', () => {
		const plan = planBatchTicketMove([t('A-0002/A-0021')], 'A-0002', [], 'A-0002');
		assert.strictEqual(formatBatchMoveProblems(plan.problems), 'A-0021 (A-0002/A-0021): already directly under A-0002');
	});

	test('UI-102: an entry naming a ticket of another workspace is no missing target; a one-sided link to it is found and fixed there', () => {
		const snap = (id: string, o: Partial<{ linkTo: string[]; linkedBy: string[]; dependsOn: string[]; workspace: string }> = {}) => ({ id, ticketPath: id, recordedPath: id, removed: false, isWorkspaceRoot: false, linkTo: [], linkedBy: [], dependsOn: [], ...o });
		const local = [snap('A-0001', { linkTo: ['B-0001', 'B-0002'], dependsOn: ['B-0001'] })];
		const external = [snap('B-0001', { linkedBy: ['A-0001'], workspace: 'ws-b' }), snap('B-0002', { workspace: 'ws-b' })];
		const issues = findTicketRelationIssues(local, external);
		assert.deepStrictEqual(issues.map(i => `${i.field}:${i.value}:${i.problem}`), ['Link To:B-0002:one_sided']);
		assert.deepStrictEqual(findTicketRelationIssues(local).map(i => i.problem), ['missing_target', 'missing_target', 'missing_target']);
		assert.match(findTicketRelationIssues(local)[0].message, /which is no ticket of any workspace/);
		const fixes = planRelationFixes(issues, local, external);
		assert.deepStrictEqual(fixes, [{ ticket_id: 'B-0002', ticket_path: 'B-0002', workspace: 'ws-b', add: { 'Linked By': ['A-0001'] }, remove: {} }]);
	});

	test('CI-135: loops of tickets waiting for each other: each once, closed, with the children edges said plainly', () => {
		const edges: Record<string, IWaitEdge[]> = {
			a: [{ to: 'b', viaChildren: false }], b: [{ to: 'c', viaChildren: false }], c: [{ to: 'a', viaChildren: true }, { to: 'd', viaChildren: false }],
			d: [], e: [{ to: 'e', viaChildren: false }]
		};
		const loops = findWaitCycles(['b', 'a', 'c', 'd', 'e'], k => edges[k] ?? []);
		assert.deepStrictEqual(loops.map(l => [l.keys.join(''), l.viaChildren]), [['bcab', [false, true, false]], ['ee', [false]]]);
		assert.strictEqual(waitCycleProblem(['A', 'B', 'A'], [false, true]), 'A would depend on itself through A → B → A (B runs after its children finish, and A is one of them)');
		assert.strictEqual(mutualLinkProblem('S', 'T', true), 'T already links to S (it is in S\'s Linked By); two tickets link only one way');
		assert.deepStrictEqual([hiddenPickTicketsLine(0, 'cycle'), hiddenPickTicketsLine(1, 'cycle'), hiddenPickTicketsLine(3, 'mutual')], ['', '1 ticket is not shown: picking it would make tickets wait for each other.', '3 tickets are not shown: they already link to this ticket.']);
	});

	test('CI-135: findWaitPath gives the shortest path, or none', async () => {
		const edges: Record<string, IWaitEdge[]> = { a: [{ to: 'b', viaChildren: false }, { to: 'c', viaChildren: false }], b: [{ to: 'd', viaChildren: false }], c: [{ to: 'd', viaChildren: true }], d: [] };
		const path = await findWaitPath('a', 'd', async k => edges[k] ?? []);
		assert.deepStrictEqual(path, { keys: ['a', 'b', 'd'], viaChildren: [false, false] });
		assert.strictEqual(await findWaitPath('d', 'a', async k => edges[k] ?? []), undefined);
	});

	test('CI-135: two tickets linking to each other are reported once, not fixable', () => {
		const snap = (id: string, linkTo: string[], linkedBy: string[]) => ({ id, ticketPath: id, recordedPath: id, removed: false, isWorkspaceRoot: false, linkTo, linkedBy, dependsOn: [] });
		const issues = findTicketRelationIssues([snap('A-0001', ['A-0002'], ['A-0002']), snap('A-0002', ['A-0001'], ['A-0001'])]);
		assert.deepStrictEqual(issues.map(i => [i.ticket_id, i.problem, i.value, i.fixable]), [['A-0001', 'mutual_link', 'A-0002', false]]);
		assert.deepStrictEqual(planRelationFixes(issues, []), []);
	});
});
