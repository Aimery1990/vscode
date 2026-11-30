/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField, ICustomModule, IStatusDefinition, LEGACY_DEFAULT_STATUS_DEFINITIONS } from '../../../entityPersistence/common/entityPersistence.js';
import { alignedMergeRows, alignTwoWay, IAlignedMergeRow } from '../../common/templateMergeAlignment.js';
import { templateMergeRows } from '../../common/templateMergeRows.js';

function tpl(fields: ICustomField[], extra: Partial<ICustomModule> = {}): ICustomModule {
	return { id: 'xxx', name: 'xxx', color: '#06b6d4', icon: 'beaker', fields, ...extra };
}
const ARCHIVED: IStatusDefinition = { id: 'archived', label: 'Archived', color: '#93c5fd', category: 'Archived' };
const show = (lines: IAlignedMergeRow[]) => lines.map(l => `${l.left?.text ?? '·'} | ${l.change}${l.row ? '*' : ''} | ${l.right?.text ?? '·'}`);

suite('aligned merge rows (UI-61)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('alignTwoWay: pairs on one line, right-only and left-only lines interleaved where they belong', () => {
		// left: A B C D, right: A X C E D (B deleted, X / E added)
		assert.deepStrictEqual(alignTwoWay(4, 5, [{ left: 0, right: 0 }, { left: 2, right: 2 }, { left: 3, right: 4 }]), [
			{ left: 0, right: 0 }, { left: 1 }, { right: 1 }, { left: 2, right: 2 }, { right: 3 }, { left: 3, right: 4 }
		]);
		// deleted first item, two deleted in a row keep their order
		assert.deepStrictEqual(alignTwoWay(3, 1, [{ left: 2, right: 0 }]), [{ left: 0 }, { left: 1 }, { left: 2, right: 0 }]);
		assert.deepStrictEqual(alignTwoWay(0, 2, []), [{ right: 0 }, { right: 1 }]);
	});

	test('the screenshot case: Description added, python card renamed, Tags added, Python Script deleted, Archived added', () => {
		const v1: ICustomField[] = [
			{ id: 'title', label: 'Title', type: 'text' },
			{ id: 'job_urls', label: 'Python Linkedin Job View Urls', type: 'python', pythonCode: 'x = 1' },
			{ id: 'py_script', label: 'Python Script', type: 'python', pythonCode: 'y = 2' },
			{ id: 'output_1', label: 'Output', type: 'output' }
		];
		const v3: ICustomField[] = [
			{ id: 'title', label: 'Title', type: 'text' },
			{ id: 'description_1', label: 'Description 1', type: 'textarea' },
			{ id: 'job_urls', label: 'Python Linkedin Job View Urlss', type: 'python', pythonCode: 'x = 1' },
			{ id: 'tags_1', label: 'Tags 1', type: 'text' },
			{ id: 'tags_2', label: 'Tags 2', type: 'text' },
			{ id: 'output_1', label: 'Output', type: 'output' }
		];
		const from = tpl(v1, { version: 1, statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS] });
		const to = tpl(v3, { version: 3, statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS, ARCHIVED] });
		const rows = templateMergeRows(from, to);
		const lines = alignedMergeRows(from, to, rows);
		assert.deepStrictEqual(show(lines.filter(l => l.section === 'components')), [
			'Title (text) | same | Title (text)',
			'· | added* | Description 1 (textarea)',
			'Python Linkedin Job View Urls (python) | modified* | Python Linkedin Job View Urlss (python)',
			'Python Script (python) | removed* | ·',
			'· | added* | Tags 1 (text)',
			'· | added* | Tags 2 (text)',
			'Output (output) | same | Output (output)'
		]);
		assert.strictEqual(lines.find(l => l.change === 'modified')?.detail, 'renamed from "Python Linkedin Job View Urls"');
		assert.deepStrictEqual(lines.find(l => l.change === 'modified')?.badges, ['Renamed'], 'a rename alone: Renamed');
		assert.deepStrictEqual(show(lines.filter(l => l.section === 'statuses')), [
			'Todo | same | Todo', 'In Progress | same | In Progress', 'Done | same | Done', 'Blocked | same | Blocked', 'Removed | same | Removed',
			'· | added* | Archived'
		]);
		// every merge row is on exactly one line
		const keys = lines.filter(l => l.row).map(l => l.row!.key);
		assert.deepStrictEqual([...keys].sort(), rows.map(r => r.key).sort());
		assert.strictEqual(new Set(keys).size, keys.length);
	});

	test('statuses: renamed / recolored on one line, removed with a right placeholder, ids drive the pairing', () => {
		const from = tpl([], { statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }, { id: 'review', label: 'Review', color: '#fbbf24', category: 'In Progress' }, { id: 'done', label: 'Done', color: '#34d399', category: 'Done' }] });
		const to = tpl([], { statuses: [{ id: 'todo', label: 'Backlog', color: '#818cf8', category: 'Todo' }, { id: 'done', label: 'Done', color: '#22c55e', category: 'Done' }] });
		const lines = alignedMergeRows(from, to, templateMergeRows(from, to)).filter(l => l.section === 'statuses');
		assert.deepStrictEqual(show(lines), ['Todo | modified* | Backlog · Todo', 'Review · In Progress | removed* | ·', 'Done | modified* | Done']);
		assert.deepStrictEqual(lines.map(l => [l.left?.color, l.right?.color]), [['#818cf8', '#818cf8'], ['#fbbf24', undefined], ['#34d399', '#22c55e']]);
		assert.deepStrictEqual(lines.map(l => l.badges), [['Renamed'], undefined, ['Modified']]);
	});

	test('settings: one line each, old value left, new right; added / removed have a placeholder', () => {
		const from = tpl([], { prompt: 'old prompt', statusOnSuccessfulRun: 'Done' });
		const to = tpl([], { prompt: 'new prompt', icon: 'rocket' });
		const lines = alignedMergeRows(from, to, templateMergeRows(from, to)).filter(l => l.section === 'settings');
		assert.deepStrictEqual(lines.map(l => [l.caption, l.left?.text, l.change, l.right?.text]), [
			['Icon', 'beaker', 'modified', 'rocket'],
			['Type prompt', 'old prompt', 'modified', 'new prompt'],
			['After a successful run, set status to', 'Done', 'removed', undefined]
		]);
	});
});
