/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isSealedTicketStatus } from '../../../customModules/common/templateVersions.js';
import { countSubtasks, groupLifecycleStatuses } from '../../common/ticketBoardModel.js';
import { canFollow, childOutcome } from '../../common/ticketFollowChildren.js';
import { groupStatusOptions, resolveEffectiveStatusOptions } from '../../common/ticketStatusPicker.js';
import { FINISHED_CATEGORIES, parseHiddenCategories, resolveHiddenCategories } from '../../common/ticketVisibility.js';
import { categoryMapFromLifecycle, createDefaultCategoryMap, createEmptyCategoryMap, inferStatusCategory, lifecycleFromCategoryMap, STATUS_CATEGORIES, STATUS_CATEGORY_COLORS, validateCategoryMap } from '../../common/workspaceLifecycle.js';
import { CanonicalStatusCategory } from '../../common/workspacesExplorer.js';

suite('Archived status category (CI-88)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the categories (dialogs, AI tools, tree filter) include Archived, with its own light blue color', () => {
		assert.deepStrictEqual([...STATUS_CATEGORIES], ['Todo', 'In Progress', 'Done', 'Blocked', 'Archived', 'Removed']);
		assert.strictEqual(STATUS_CATEGORY_COLORS['Archived'].text, '#93c5fd');
		const others = STATUS_CATEGORIES.filter(c => c !== 'Archived').map(c => STATUS_CATEGORY_COLORS[c].text);
		assert.ok(!others.includes(STATUS_CATEGORY_COLORS['Archived'].text));
		assert.deepStrictEqual(createEmptyCategoryMap()['Archived'], []);
		// 2026-11-30 (CI-96): CI-94 gives the default lifecycle an Archived status (CI-88 had left it to the user); category order here
		assert.deepStrictEqual(lifecycleFromCategoryMap(createDefaultCategoryMap()).statuses, ['Todo', 'In Progress', 'Done', 'Blocked', 'Archived', 'Removed']);
	});

	test('inferCategory: names with "archive" are Archived, no longer Removed', () => {
		assert.strictEqual(inferStatusCategory('Archived'), 'Archived');
		assert.strictEqual(inferStatusCategory('archive'), 'Archived');
		assert.strictEqual(inferStatusCategory('Removed'), 'Removed');
		assert.strictEqual(inferStatusCategory('Cancelled'), 'Removed');
		assert.strictEqual(inferStatusCategory('Done'), 'Done');
		assert.strictEqual(inferStatusCategory('Backlog'), 'Todo');
	});

	test('the lifecycle matrix keeps an Archived status in Archived; Removed is still required and picks the removed status', () => {
		const map = categoryMapFromLifecycle(['Todo', 'Done', 'Archived', 'Removed'], { 'Todo': 'Todo', 'Done': 'Done', 'Archived': 'Archived', 'Removed': 'Removed' }, 'Removed');
		assert.deepStrictEqual(map['Archived'], ['Archived']);
		const config = lifecycleFromCategoryMap(map);
		assert.strictEqual(config.mapping['Archived'], 'Archived');
		assert.strictEqual(config.removedStatus, 'Removed');
		// a mapping saved earlier with Archived -> Removed stays as saved
		const legacy = categoryMapFromLifecycle(['Todo', 'Archived'], { 'Todo': 'Todo', 'Archived': 'Removed' }, 'Archived');
		assert.deepStrictEqual(legacy['Removed'], ['Archived']);
		assert.deepStrictEqual(legacy['Archived'], []);
		const onlyArchived = createEmptyCategoryMap();
		onlyArchived['Todo'] = ['Todo'];
		onlyArchived['Archived'] = ['Archived'];
		assert.ok(validateCategoryMap(onlyArchived));
	});

	test('sealed (CI-84): an Archived-category template status seals the ticket', () => {
		const statuses = [
			{ id: 'open', label: 'Open', color: '#fff', category: 'Todo' as const },
			{ id: 'shelved', label: 'Shelved', color: '#93c5fd', category: 'Archived' as const }
		];
		assert.strictEqual(isSealedTicketStatus('Shelved', statuses), true);
		assert.strictEqual(isSealedTicketStatus('Open', statuses), false);
		assert.strictEqual(isSealedTicketStatus('Archived', undefined), true);
	});

	test('completion (CI-75 / CI-86): an Archived child counts like Done, even with a failed run; an Archived ticket never changes automatically', () => {
		assert.strictEqual(childOutcome({ statusCategory: 'Archived' }), 'success');
		assert.strictEqual(childOutcome({ statusCategory: 'Archived', failing: true }), 'success');
		assert.strictEqual(childOutcome({ statusCategory: 'Done' }), 'success');
		assert.strictEqual(childOutcome({ statusCategory: 'Removed' }), 'ignored');
		assert.strictEqual(canFollow('task', 'Archived'), false);
		assert.strictEqual(canFollow('task', 'Done'), true);
		assert.deepStrictEqual(countSubtasks([{ category: 'Done', removed: false }, { category: 'Archived', removed: false }, { category: 'Todo', removed: false }, { category: 'Removed', removed: false }]), { done: 2, total: 3 });
	});

	test('tree filter: Archived is visible by default and hidden with Done by the "Hide Done, Archived & Removed" preset', () => {
		assert.strictEqual(parseHiddenCategories(undefined).has('Archived'), false);
		assert.deepStrictEqual([...FINISHED_CATEGORIES], ['Done', 'Archived', 'Removed']);
		assert.ok(resolveHiddenCategories(undefined, true).has('Archived'));
		assert.ok(parseHiddenCategories('["Archived"]').has('Archived'));
	});

	test('status options: a template status with category Archived is grouped under Archived', () => {
		const ws = { statuses: ['Todo', 'Done', 'Removed'], getCategory: (s?: string): CanonicalStatusCategory => s === 'Done' ? 'Done' : s === 'Removed' ? 'Removed' : 'Todo' };
		const eff = resolveEffectiveStatusOptions([{ label: 'Todo', category: 'Todo' }, { label: 'Done', category: 'Done' }, { label: 'Archived', category: 'Archived' }], ws);
		assert.strictEqual(eff.source, 'template');
		const groups = groupStatusOptions(eff.options, 'Archived');
		assert.deepStrictEqual(groups.map(g => g.category), ['Todo', 'Done', 'Archived']);
		assert.strictEqual(groups[2].color, '#93c5fd');
		assert.ok(groups[2].items[0].isCurrent);
		// the board groups an Archived workspace status in its own column group
		assert.deepStrictEqual(groupLifecycleStatuses({ statuses: ['Todo', 'Archived'], getCategory: s => inferStatusCategory(s || '') })['Archived'], ['Archived']);
	});
});
