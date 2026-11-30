/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField, ICustomModule, IStatusDefinition } from '../../../entityPersistence/common/entityPersistence.js';
import { IAlignedMergeRow } from '../../common/templateMergeAlignment.js';
import {
	applyTemplateDecisions, computeTemplateChangeState, createTemplateSnapshot, hashTemplateFields, normalizeTemplateFields, snapshotAfterUpdate,
	snapshotContentHash, TEMPLATE_LEGACY_KEY
} from '../../common/templateSnapshot.js';
import { isTemplateHintDismissed, ticketVersionHintState } from '../../common/templateVersions.js';
import { defaultTicketRowChoice, ticketDecisions, ticketRowChoices, ticketVersionCompare, ticketVersionTemplate } from '../../common/ticketVersionCompare.js';

const S = (id: string, label: string, color: string, category: IStatusDefinition['category']): IStatusDefinition => ({ id, label, color, category });
const ST1 = [S('todo', 'Todo', '#818cf8', 'Todo'), S('in_progress', 'In Progress', '#fbbf24', 'In Progress'), S('done', 'Done', '#34d399', 'Done')];
const ST2 = [...ST1, S('review', 'Review', '#f97316', 'In Progress')];
const V1: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'amount', label: 'Amount', type: 'number' },
	{ id: 'code', label: 'Check Code', type: 'python', pythonCode: 'OUTPUT = 1\n' }
];
/** v2: Notes renamed to Remarks, Amount deleted, Owner added (and a Review status) */
const V2: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Remarks', type: 'textarea' },
	{ id: 'owner', label: 'Owner', type: 'text' },
	{ id: 'code', label: 'Check Code', type: 'python', pythonCode: 'OUTPUT = 1\n' }
];
const tpl = (fields: ICustomField[], version: number, statuses: IStatusDefinition[]): ICustomModule => ({ id: 'ui66', name: 'UI66 Case', color: '#06b6d4', icon: 'beaker', fields, version, statuses });
const show = (lines: readonly IAlignedMergeRow[]) => lines.map(l => `${l.left?.text ?? '·'} | ${l.change} | ${l.right?.text ?? '·'}`);
const hintOf = (snapshot: ReturnType<typeof createTemplateSnapshot>, live: ICustomModule) => {
	const state = computeTemplateChangeState(snapshot, live);
	return ticketVersionHintState(state.changed, state.liveVersion, state.ticketVersion, isTemplateHintDismissed(snapshot, state.liveHash));
};

suite('ticket version compare (UI-66)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('hint cause: a matching ticket is on the workspace version, whatever hash / number its snapshot stored', () => {
		const live = tpl(V1, 1, ST1);
		// a snapshot written before the template's versions were renumbered (records v3) with a hash stored by an older canonicalisation
		const snap = { ...createTemplateSnapshot(tpl(V1, 3, ST1), 'created'), hash: 'stale0000000000000000000000000000000000000' };
		const state = computeTemplateChangeState(snap, live);
		assert.strictEqual(state.changed, false, 'the components are compared, not the stored hash');
		assert.strictEqual(state.ticketVersion, 1, 'same components as the workspace v1: the ticket is on v1 (not "uses v3")');
		assert.strictEqual(hintOf(snap, live), undefined);
		assert.strictEqual(snapshotContentHash(snap), hashTemplateFields(normalizeTemplateFields(live)));
		// Legacy cards do not count
		const withLegacy = { ...snap, fields: [...snap.fields, { id: 'old', label: 'Old', type: 'text', [TEMPLATE_LEGACY_KEY]: true } as ICustomField] };
		assert.strictEqual(computeTemplateChangeState(withLegacy, live).changed, false);
	});

	test('after an update to the workspace\'s Latest: no hint and no prompt', () => {
		const live = tpl(V2, 2, ST2);
		const snap = createTemplateSnapshot(tpl(V1, 1, ST1), 'created');
		assert.strictEqual(hintOf(snap, live)?.label, 'v2 available');
		const cmp = ticketVersionCompare(snap, tpl(V1, 1, ST1), live);
		const { fields } = applyTemplateDecisions({ Notes: 'n', Amount: '4' }, snap.fields, normalizeTemplateFields(live), ticketDecisions(cmp.rows, new Map()));
		const after = { ...snapshotAfterUpdate(snap, live, fields), templateVersion: 2 };
		assert.strictEqual(hintOf(after, live), undefined);
		assert.strictEqual(ticketVersionCompare(after, live, live).matches, true, 'reopening "Change Template Version" on Latest: already matches');
	});

	test('upgrade v1 -> v2: aligned lines with placeholders, the new status, the per-ticket choices', () => {
		const v1 = tpl(V1, 1, ST1), v2 = tpl(V2, 2, ST2);
		const cmp = ticketVersionCompare(createTemplateSnapshot(v1, 'created'), v1, v2);
		assert.strictEqual(cmp.matches, false);
		assert.deepStrictEqual(show(cmp.lines), [
			'Title (text) | same | Title (text)',
			'Notes (textarea) | modified | Remarks (textarea)',
			'Amount (number) | removed | ·',
			'· | added | Owner (text)',
			'Check Code (python) | same | Check Code (python)',
			'Todo | same | Todo',
			'In Progress | same | In Progress',
			'Done | same | Done',
			'· | added | Review · In Progress'
		]);
		const renamed = cmp.lines.find(l => l.right?.text === 'Remarks (textarea)')!;
		assert.deepStrictEqual(renamed.badges, ['Renamed']);
		const byKey = new Map(cmp.rows.map(r => [r.key, r]));
		assert.deepStrictEqual(ticketRowChoices(byKey.get('component:modified:notes')!), ['apply', 'skip']);
		assert.deepStrictEqual(ticketRowChoices(byKey.get('component:deleted:amount')!), ['hide', 'legacy', 'skip']);
		assert.deepStrictEqual(ticketRowChoices(byKey.get('component:added:owner')!), []);
		assert.deepStrictEqual(ticketRowChoices(byKey.get('status:review')!), [], 'statuses are the workspace\'s: no choice');
		assert.strictEqual(defaultTicketRowChoice(byKey.get('component:deleted:amount')!), 'hide');
		// the choices become the CI-83 decisions (by step key); new components are always added
		assert.deepStrictEqual([...ticketDecisions(cmp.rows, new Map())], [['modified:notes', 'apply'], ['added:owner', 'apply'], ['deleted:amount', 'hide']]);
		assert.deepStrictEqual([...ticketDecisions(cmp.rows, new Map([['component:modified:notes', 'skip'], ['component:deleted:amount', 'legacy']]))],
			[['modified:notes', 'skip'], ['added:owner', 'apply'], ['deleted:amount', 'legacy']]);
	});

	test('downgrade v2 -> v1 shows the reverse', () => {
		const v1 = tpl(V1, 1, ST1), v2 = tpl(V2, 2, ST2);
		const cmp = ticketVersionCompare(createTemplateSnapshot(v2, 'created'), v2, v1);
		assert.deepStrictEqual(show(cmp.lines), [
			'Title (text) | same | Title (text)',
			'Remarks (textarea) | modified | Notes (textarea)',
			'Owner (text) | removed | ·',
			'· | added | Amount (number)',
			'Check Code (python) | same | Check Code (python)',
			'Todo | same | Todo',
			'In Progress | same | In Progress',
			'Done | same | Done',
			'Review · In Progress | removed | ·'
		]);
	});

	test('no differences: already matches (also when only the order or the statuses differ)', () => {
		const v1 = tpl(V1, 1, ST1);
		assert.strictEqual(ticketVersionCompare(createTemplateSnapshot(v1, 'created'), v1, v1).matches, true);
		assert.strictEqual(ticketVersionCompare(createTemplateSnapshot(v1, 'created'), v1, { ...v1, version: 3, statuses: ST2 }).matches, true, 'statuses are the workspace\'s');
		const reordered = tpl([V1[0], V1[3], V1[1], V1[2]], 1, ST1);
		assert.strictEqual(ticketVersionCompare(createTemplateSnapshot(v1, 'created'), v1, reordered).matches, true, 'a move alone is no change to confirm');
		assert.strictEqual(ticketVersionCompare(createTemplateSnapshot(v1, 'created'), v1, tpl(V2, 2, ST1)).matches, false);
	});

	test('the left column\'s version: by content, else by number', () => {
		const v1 = tpl(V1, 1, ST1), v2 = tpl(V2, 2, ST2);
		const versions = [v2, v1].map(t => ({ version: t.version!, template: t, hash: hashTemplateFields(normalizeTemplateFields(t)), sources: ['workspace' as const], latest: t === v2 }));
		assert.strictEqual(ticketVersionTemplate(versions, createTemplateSnapshot(v1, 'created'), 1), v1);
		assert.strictEqual(ticketVersionTemplate(versions, createTemplateSnapshot({ ...v1, version: 7 }, 'created'), 7), v1, 'content first');
		assert.strictEqual(ticketVersionTemplate(versions, createTemplateSnapshot(tpl([V1[0]], 2, ST1), 'created'), 2), v2, 'else the number');
		assert.strictEqual(ticketVersionTemplate(versions, createTemplateSnapshot(tpl([V1[0]], 5, ST1), 'created'), 5), undefined);
	});
});
