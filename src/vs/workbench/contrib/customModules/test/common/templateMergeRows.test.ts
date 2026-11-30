/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField, ICustomModule, IStatusDefinition, LEGACY_DEFAULT_STATUS_DEFINITIONS } from '../../../entityPersistence/common/entityPersistence.js';
import { applyMergeRows, statusMergeRows, templateMergeRows } from '../../common/templateMergeRows.js';
import { templateContentHash } from '../../common/templateSnapshot.js';
import { pickerHint } from '../../common/templateVersions.js';

const F1: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'amount', label: 'Amount', type: 'number' }
];
const F2: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Remarks', type: 'textarea', defaultContent: 'x' },
	{ id: 'owner', label: 'Owner', type: 'text' }
];
const ARCHIVED: IStatusDefinition = { id: 'archived', label: 'Archived', color: '#94a3b8', category: 'Removed' };

function tpl(fields: ICustomField[], extra: Partial<ICustomModule> = {}): ICustomModule {
	return { id: 'xxx', name: 'xxx', color: '#06b6d4', icon: 'beaker', fields, ...extra };
}

suite('merge panel rows (UI-57)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the xxx case: the only change is the "Archived" status: one row', () => {
		const copy = tpl(F1, { version: 1, basedOnGlobalVersion: 1, statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS] });
		const global = tpl(F1, { version: 2, statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS, ARCHIVED] });
		const rows = templateMergeRows(copy, global);
		assert.deepStrictEqual(rows.map(r => [r.key, r.change, r.label]), [['status:archived', 'added', '+ Status: Archived (category Removed)']]);
		const merged = applyMergeRows(copy, global, rows, new Set(rows.map(r => r.key)));
		assert.deepStrictEqual(merged.statuses?.map(s => s.label), ['Todo', 'In Progress', 'Done', 'Blocked', 'Removed', 'Archived']);
		assert.strictEqual(merged.skippedGlobalChanges, undefined);
		assert.strictEqual(pickerHint(global, merged), undefined, 'merged: no hint');
	});

	test('status rows: added, removed, renamed / recolored / re-categorized, one row each', () => {
		const from: IStatusDefinition[] = [
			{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' },
			{ id: 'review', label: 'Review', color: '#fbbf24', category: 'In Progress' },
			{ id: 'done', label: 'Done', color: '#34d399', category: 'Done' }
		];
		const to: IStatusDefinition[] = [
			{ id: 'todo', label: 'Backlog', color: '#818cf8', category: 'Todo' },
			{ id: 'done', label: 'Done', color: '#22c55e', category: 'Done' },
			ARCHIVED
		];
		assert.deepStrictEqual(statusMergeRows({ statuses: from }, { statuses: to }).map(r => [r.change, r.label, r.detail]), [
			['modified', 'Status: Backlog', 'renamed from "Todo"'],
			['modified', 'Status: Done', 'color #34d399 → #22c55e'],
			['added', '+ Status: Archived (category Removed)', undefined],
			['removed', '\u2212 Status: Review', undefined]
		]);
		assert.deepStrictEqual(statusMergeRows({ statuses: [{ ...from[0], category: 'Blocked' }] }, { statuses: [from[0]] })[0].detail, 'category Blocked → Todo');
	});

	test('component, after-run and other setting rows; N counts all of them', () => {
		const copy = tpl(F1, { version: 3, prompt: 'old prompt', statusOnSuccessfulRun: 'Done', statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS] });
		const global = tpl(F2, { version: 4, prompt: 'new prompt', icon: 'rocket', statusOnSuccessfulRun: 'Archived', statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS, ARCHIVED] });
		const rows = templateMergeRows(copy, global);
		assert.deepStrictEqual(rows.map(r => r.key), [
			'component:modified:notes', 'component:added:owner', 'component:deleted:amount', 'status:archived',
			'setting:icon', 'setting:prompt', 'setting:statusOnSuccessfulRun'
		]);
		const notes = rows.find(r => r.key === 'component:modified:notes')!;
		assert.deepStrictEqual([notes.label, notes.detail], ['Component: Remarks (textarea)', 'renamed from "Notes", default value']);
		assert.strictEqual(rows.find(r => r.key === 'component:deleted:amount')?.label, '\u2212 Component: Amount (number)');
		assert.strictEqual(rows.find(r => r.key === 'setting:prompt')?.label, 'Type prompt: old prompt → new prompt');
		assert.strictEqual(rows.find(r => r.key === 'setting:statusOnSuccessfulRun')?.label, 'After a successful run, set status to: Done → Archived');
	});

	test('partial apply: only the checked rows; based on the global version and content; the rest recorded as skipped', () => {
		const copy = tpl(F1, { version: 3, prompt: 'old prompt', basedOnGlobalVersion: 3, statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS] });
		const global = tpl(F2, { version: 4, prompt: 'new prompt', icon: 'rocket', statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS, ARCHIVED] });
		const rows = templateMergeRows(copy, global);
		const selected = new Set(['component:modified:notes', 'status:archived', 'setting:icon', 'component:deleted:amount']);
		const merged = applyMergeRows(copy, global, rows, selected, new Set(['component:deleted:amount']));
		// Remarks taken, Owner left out, Amount removed (checked + Remove)
		assert.deepStrictEqual(merged.fields?.map(f => f.label), ['Title', 'Remarks']);
		assert.deepStrictEqual([merged.prompt, merged.icon], ['old prompt', 'rocket']);
		assert.ok(merged.statuses?.some(s => s.id === 'archived'));
		assert.deepStrictEqual(merged.skippedGlobalChanges, ['component:added:owner', 'setting:prompt']);
		assert.deepStrictEqual([merged.version, merged.basedOnGlobalVersion, merged.basedOnGlobalHash], [4, 4, templateContentHash(global)]);
		assert.strictEqual(pickerHint(global, merged), undefined, 'the hint does not come back for the same content');
		// a checked removed component the person keeps stays, and is recorded as not taken
		const kept = applyMergeRows(copy, global, rows, new Set(rows.map(r => r.key)));
		assert.ok(kept.fields?.some(f => f.id === 'amount'));
		assert.deepStrictEqual(kept.skippedGlobalChanges, ['component:deleted:amount']);
	});

	test('partial status apply keeps the workspace lifecycle for unchecked rows', () => {
		const from = tpl(F1, { statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }, { id: 'review', label: 'Review', color: '#fbbf24', category: 'In Progress' }, { id: 'done', label: 'Done', color: '#34d399', category: 'Done' }] });
		const to = tpl(F1, { version: 2, statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }, { id: 'done', label: 'Done', color: '#34d399', category: 'Done' }, ARCHIVED] });
		const rows = templateMergeRows(from, to);
		const merged = applyMergeRows(from, to, rows, new Set(['status:archived']));
		assert.deepStrictEqual(merged.statuses?.map(s => s.id), ['todo', 'review', 'done', 'archived']);
		assert.deepStrictEqual(merged.skippedGlobalChanges, ['status:review']);
	});
});
