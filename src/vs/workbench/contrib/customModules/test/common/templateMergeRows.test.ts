/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField, ICustomModule, IStatusDefinition, LEGACY_DEFAULT_STATUS_DEFINITIONS } from '../../../entityPersistence/common/entityPersistence.js';
import { applyTemplateUpdate, DeletedItemChoice, isDeletedItemRow, mergeRowCounts, statusMergeRows, templateMergeRows } from '../../common/templateMergeRows.js';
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
		const merged = applyTemplateUpdate(copy, global, rows);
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

	test('UI-61: only deleted components / statuses have a choice (Hide / Keep visible); header counts', () => {
		const copy = tpl(F1, { version: 3, prompt: 'old prompt', statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS, { id: 'review', label: 'Review', color: '#f97316', category: 'In Progress' }] });
		const global = tpl(F2, { version: 4, prompt: 'new prompt', statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS, ARCHIVED] });
		const rows = templateMergeRows(copy, global);
		assert.deepStrictEqual(rows.filter(isDeletedItemRow).map(r => r.key), ['component:deleted:amount', 'status:review']);
		assert.deepStrictEqual(mergeRowCounts(rows), { added: 2, modified: 2, removed: 2 });
	});

	test('UI-61 Update to vN: the new version as a whole; deleted items kept hidden (default); no hint afterwards', () => {
		const copy = tpl(F1, { version: 3, prompt: 'old prompt', basedOnGlobalVersion: 3, skippedGlobalChanges: ['setting:prompt'], statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS] });
		const global = tpl(F2, { version: 4, prompt: 'new prompt', icon: 'rocket', statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS, ARCHIVED] });
		const rows = templateMergeRows(copy, global);
		const merged = applyTemplateUpdate(copy, global, rows);
		assert.deepStrictEqual(merged.fields?.map(f => `${f.label}${f.disabled ? ' (hidden)' : ''}`), ['Title', 'Remarks', 'Amount (hidden)', 'Owner']);
		assert.strictEqual(merged.fields?.find(f => f.id === 'notes')?.defaultContent, 'x', 'modified: the new version');
		assert.deepStrictEqual([merged.prompt, merged.icon], ['new prompt', 'rocket']);
		assert.ok(merged.statuses?.some(s => s.id === 'archived'));
		assert.strictEqual(merged.skippedGlobalChanges, undefined, 'no partial merge');
		assert.deepStrictEqual([merged.version, merged.basedOnGlobalVersion, merged.basedOnGlobalHash], [4, 4, templateContentHash(global)]);
		assert.strictEqual(pickerHint(global, merged), undefined, 'the hint does not come back for the same content');
	});

	test('UI-61 Update to vN: Keep visible keeps a deleted component / status as it is', () => {
		const copy = tpl(F1, { version: 3 });
		const global = tpl(F2, { version: 4 });
		const rows = templateMergeRows(copy, global);
		const merged = applyTemplateUpdate(copy, global, rows, new Map<string, DeletedItemChoice>([['component:deleted:amount', 'keep']]));
		assert.deepStrictEqual(merged.fields?.map(f => `${f.label}${f.disabled ? ' (hidden)' : ''}`), ['Title', 'Remarks', 'Amount', 'Owner']);
	});

	test('UI-61 statuses: the new lifecycle, each deleted status kept after the one it followed (hidden or visible)', () => {
		const from = tpl(F1, { statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }, { id: 'review', label: 'Review', color: '#fbbf24', category: 'In Progress' }, { id: 'done', label: 'Done', color: '#34d399', category: 'Done' }] });
		const to = tpl(F1, { version: 2, statuses: [{ id: 'todo', label: 'Backlog', color: '#818cf8', category: 'Todo' }, { id: 'done', label: 'Done', color: '#22c55e', category: 'Done' }, ARCHIVED] });
		const rows = templateMergeRows(from, to);
		const run = (choices: [string, DeletedItemChoice][]) => applyTemplateUpdate(from, to, rows, new Map(choices)).statuses?.map(s => `${s.label}${s.hidden ? '(hidden)' : ''}:${s.color}`);
		assert.deepStrictEqual(run([]), ['Backlog:#818cf8', 'Review(hidden):#fbbf24', 'Done:#22c55e', 'Archived:#94a3b8']);
		assert.deepStrictEqual(run([['status:review', 'keep']]), ['Backlog:#818cf8', 'Review:#fbbf24', 'Done:#22c55e', 'Archived:#94a3b8']);
	});
});
