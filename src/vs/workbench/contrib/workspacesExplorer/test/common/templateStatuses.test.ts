/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isSealedTicketStatus } from '../../../customModules/common/templateVersions.js';
import { decideStatusAfterRun, defaultBlockedStatus, defaultDoneStatus, defaultInProgressStatus } from '../../../workflowsManager/common/runCompletionStatus.js';
import { buildTemplateStatusUnion, buildTicketStatusInfo, DEFAULT_TICKET_STATUS_INFO, NO_STATUS_CHIP_TEXT, resolveTicketStatusChip, withAddedGlobalStatuses } from '../../common/templateStatuses.js';
import { ITemplateStatusLike } from '../../common/ticketStatusPicker.js';
import { buildTicketBoard } from '../../common/ticketBoardModel.js';
import { applyStatusFilterWithPaths } from '../../common/ticketFilterPath.js';
import { countSubtree } from '../../common/ticketSubtreeCount.js';
import { FINISHED_CATEGORIES, isCategoryHidden, isHiddenByStatusFilter, StatusFilter, toggleStatusFilterCategory, toggleStatusFilterName } from '../../common/ticketVisibility.js';
import { CanonicalStatusCategory } from '../../common/workspacesExplorer.js';

/** A Bug-like template with its own lifecycle (custom names, custom colors). */
const BUG = [
	{ id: 'new', label: 'New', color: '#a78bfa', category: 'Todo' as const },
	{ id: 'in_review', label: 'In Review', color: '#f59e0b', category: 'In Progress' as const },
	{ id: 'shipped', label: 'Shipped', color: '#22c55e', category: 'Done' as const },
	{ id: 'stuck', label: 'Stuck', color: '#ef4444', category: 'Blocked' as const },
	{ id: 'wont_fix', label: 'Won\'t Fix', color: '#64748b', category: 'Removed' as const },
	{ id: 'shelved', label: 'Shelved', color: '#93c5fd', category: 'Archived' as const }
];

suite('Template statuses (CI-95)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('options, categories and colors come from the ticket\'s template', () => {
		const info = buildTicketStatusInfo(BUG);
		assert.strictEqual(info.source, 'template');
		assert.deepStrictEqual([...info.statuses], ['New', 'In Review', 'Shipped', 'Stuck', 'Won\'t Fix', 'Shelved']);
		assert.strictEqual(info.getCategory('in review'), 'In Progress');
		assert.strictEqual(info.getCategory('Shipped'), 'Done');
		assert.strictEqual(info.getColor('Shipped'), '#22c55e');
		assert.strictEqual(info.initialStatus, 'New');
		assert.strictEqual(info.removedStatus, 'Won\'t Fix');
		// a status the template does not define keeps a category guessed from its name (e.g. a leftover "Completed")
		assert.strictEqual(info.hasStatus('Completed'), false);
		assert.strictEqual(info.getCategory('Completed'), 'Done');
		assert.strictEqual(info.getColor('Completed'), '#34d399');
	});

	test('CI-293: a status added to the global template is offered by a workspace\'s older version too', () => {
		const archived = { id: 'archived', label: 'Archived', color: '#38bdf8', category: 'Archived' as const };
		const todo = { id: 'todo', label: 'Todo', category: 'Todo' as const };
		const own: ITemplateStatusLike[] = [todo, { id: 'removed', label: 'Removed', category: 'Removed' as const }];
		const info = buildTicketStatusInfo(withAddedGlobalStatuses(own, [...own, archived]));
		assert.deepStrictEqual([...info.statuses], ['Todo', 'Removed', 'Archived']);
		assert.strictEqual(info.getCategory('Archived'), 'Archived');
		assert.strictEqual(info.initialStatus, 'Todo');
		assert.strictEqual(own.length, 2);
		// what the workspace's version knows stays as it is: renamed (same id), same name, hidden; nothing is removed
		assert.strictEqual(withAddedGlobalStatuses(own, [{ ...todo, label: 'Backlog' }]), own);
		assert.strictEqual(withAddedGlobalStatuses(own, [{ id: 'x1', label: 'todo' }]), own);
		const hiddenOwn = [todo, { ...archived, hidden: true }];
		assert.strictEqual(withAddedGlobalStatuses(hiddenOwn, [todo, archived]), hiddenOwn);
		// a hidden global status is not added; without own statuses the system default stays
		assert.strictEqual(withAddedGlobalStatuses(own, [todo, { ...archived, hidden: true }]), own);
		assert.strictEqual(withAddedGlobalStatuses(undefined, [archived]), undefined);
		assert.strictEqual(withAddedGlobalStatuses(own, undefined), own);
	});

	test('a template without statuses borrows exactly the system default (7 statuses, CI-104)', () => {
		for (const statuses of [undefined, []]) {
			const info = buildTicketStatusInfo(statuses);
			assert.strictEqual(info.source, 'default');
			assert.deepStrictEqual([...info.statuses], ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Removed', 'Archived']);
			assert.deepStrictEqual(info.options.map(o => o.category), ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Removed', 'Archived']);
			assert.strictEqual(info.initialStatus, 'Todo');
			assert.strictEqual(info.removedStatus, 'Removed');
		}
		assert.deepStrictEqual([...DEFAULT_TICKET_STATUS_INFO.statuses], ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Removed', 'Archived']);
	});

	test('the filter union: deduplicated by name, workspace-copy statuses and the borrowed default included, ordered by category', () => {
		const union = buildTemplateStatusUnion([
			{ name: 'System default' },
			{ name: 'Task (global)' },
			{ name: 'Task (Dev Space)', statuses: [...DEFAULT_TICKET_STATUS_INFO.templateStatuses, { label: 'In Review', category: 'In Progress' }] },
			{ name: 'Bug (global)', statuses: BUG }
		]);
		assert.deepStrictEqual(union.options.map(o => `${o.category}:${o.status}`), [
			'Todo:Todo', 'Todo:New',
			'In Progress:In Progress', 'In Progress:In Review',
			'Done:Done', 'Done:Shipped',
			'Blocked:Blocked', 'Blocked:Stuck', 'Error:Error',
			'Removed:Removed', 'Removed:Won\'t Fix',
			'Archived:Archived', 'Archived:Shelved'
		]);
		assert.strictEqual(union.conflicts.length, 0);
		assert.ok(union.hasStatus('in review'));
	});

	test('a name with different categories is reported and grouped under its most common category', () => {
		const union = buildTemplateStatusUnion([
			{ name: 'A', statuses: [{ label: 'Review', category: 'In Progress' }] },
			{ name: 'B', statuses: [{ label: 'review', category: 'Done' }] },
			{ name: 'C', statuses: [{ label: 'Review', category: 'In Progress' }] }
		]);
		assert.deepStrictEqual(union.options.map(o => `${o.category}:${o.status}`), ['In Progress:Review']);
		assert.deepStrictEqual(union.conflicts, [{ status: 'Review', categories: [{ category: 'In Progress', templates: ['A', 'C'] }, { category: 'Done', templates: ['B'] }], chosen: 'In Progress' }]);
	});

	test('the filter hides by category (presets) and by name (in every template)', () => {
		const preset = new StatusFilter(FINISHED_CATEGORIES, []);
		assert.strictEqual(isHiddenByStatusFilter(preset, 'Shipped', 'Done'), true);
		assert.strictEqual(isHiddenByStatusFilter(preset, 'Shelved', 'Archived'), true);
		assert.strictEqual(isHiddenByStatusFilter(preset, 'In Review', 'In Progress'), false);
		const byName = new StatusFilter([], ['in review']);
		assert.strictEqual(isHiddenByStatusFilter(byName, 'In Review', 'In Progress'), true);
		assert.strictEqual(isHiddenByStatusFilter(byName, 'In Progress', 'In Progress'), false);
		assert.strictEqual(isHiddenByStatusFilter(StatusFilter.EMPTY, 'Done', 'Done'), false);
		// a plain set of categories is a filter too
		assert.strictEqual(isHiddenByStatusFilter(new Set<CanonicalStatusCategory>(['Done']), 'Shipped', 'Done'), true);
	});

	test('toggling statuses and categories of the union', () => {
		const options = buildTemplateStatusUnion([{ name: 'default' }, { name: 'Bug', statuses: BUG }]).options;
		// hide one status by name
		let f = toggleStatusFilterName(StatusFilter.EMPTY, { status: 'In Review', category: 'In Progress' }, options);
		assert.deepStrictEqual([...f.statuses], ['In Review']);
		assert.strictEqual(isCategoryHidden(f, 'In Progress', options), false);
		// hiding the other status of the category folds the names into the category
		f = toggleStatusFilterName(f, { status: 'In Progress', category: 'In Progress' }, options);
		assert.ok(f.categories.has('In Progress'));
		assert.deepStrictEqual([...f.statuses], []);
		// showing one status of a hidden category keeps the others hidden by name
		f = toggleStatusFilterName(f, { status: 'In Review', category: 'In Progress' }, options);
		assert.ok(!f.categories.has('In Progress'));
		assert.deepStrictEqual([...f.statuses], ['In Progress']);
		// a partly hidden category row hides all of it, a second click shows everything again
		f = toggleStatusFilterCategory(f, 'In Progress', options);
		assert.ok(f.categories.has('In Progress'));
		assert.strictEqual(f.size, 1);
		f = toggleStatusFilterCategory(f, 'In Progress', options);
		assert.strictEqual(f.size, 0);
		f = toggleStatusFilterCategory(f, 'Done', options);
		assert.ok(isCategoryHidden(f, 'Done', options));
	});

	test('the tree filter and the counts use each ticket\'s own template category', () => {
		const items = [
			{ name: 'bug shipped', status: 'Shipped', category: 'Done' as CanonicalStatusCategory },
			{ name: 'task done', status: 'Done', category: 'Done' as CanonicalStatusCategory },
			{ name: 'bug review', status: 'In Review', category: 'In Progress' as CanonicalStatusCategory },
			{ name: 'folder' }
		];
		const preset = new StatusFilter(FINISHED_CATEGORIES, []);
		const res = applyStatusFilterWithPaths(items, preset, false, i => i.category ? { status: i.status, category: i.category } : undefined, () => undefined);
		assert.deepStrictEqual(res.visible.map(i => i.name), ['bug review', 'folder']);
		const byName = applyStatusFilterWithPaths(items, new StatusFilter([], ['In Review']), false, i => i.category ? { status: i.status, category: i.category } : undefined, () => undefined);
		assert.deepStrictEqual(byName.visible.map(i => i.name), ['bug shipped', 'task done', 'folder']);
		const summary = { truncated: false, children: items.filter(i => i.category).map(i => ({ status: i.status, category: i.category, removed: false, children: [] })) };
		assert.deepStrictEqual(countSubtree(summary, new StatusFilter([], ['in review']), false), { visible: 2, total: 3, directVisible: 2, directTotal: 3, truncated: false });
	});

	test('run completion defaults and sealed checks use the template\'s categories', () => {
		const bug = buildTicketStatusInfo(BUG);
		assert.strictEqual(defaultDoneStatus(bug, bug.templateStatuses), 'Shipped');
		assert.strictEqual(defaultBlockedStatus(bug, bug.templateStatuses), 'Stuck');
		assert.strictEqual(defaultInProgressStatus(bug, bug.templateStatuses), 'In Review');
		assert.deepStrictEqual(decideStatusAfterRun({ outcome: 'success', setting: undefined, currentStatus: 'New', lifecycle: bug, templateStatuses: bug.templateStatuses }), { action: 'set', status: 'Shipped', reason: 'default (Done) after a successful run' });
		assert.deepStrictEqual(decideStatusAfterRun({ outcome: 'failed', setting: undefined, currentStatus: 'New', lifecycle: bug, templateStatuses: bug.templateStatuses }).action, 'set');
		// the borrowed default: Done / Blocked
		const plain = buildTicketStatusInfo(undefined);
		assert.strictEqual(defaultDoneStatus(plain, plain.templateStatuses), 'Done');
		assert.strictEqual(defaultBlockedStatus(plain, plain.templateStatuses), 'Blocked');
		// sealed: the template's Done / Archived / Removed categories, whatever the names
		assert.strictEqual(isSealedTicketStatus('Shipped', BUG), true);
		assert.strictEqual(isSealedTicketStatus('Shelved', BUG), true);
		assert.strictEqual(isSealedTicketStatus('In Review', BUG), false);
		assert.strictEqual(isSealedTicketStatus('Archived', undefined), true);
	});

	test('the board groups the union of the children\'s templates by category', () => {
		const union = buildTemplateStatusUnion([{ name: 'default' }, { name: 'Bug', statuses: BUG }]);
		const board = buildTicketBoard([{ status: 'Shipped' }, { status: 'Done' }, { status: 'In Review' }, { status: 'Won\'t Fix' }], union, { showRemoved: false });
		const done = board.groups.find(g => g.kind === 'Done')!;
		assert.deepStrictEqual(done.columns.map(c => `${c.status}:${c.cards.length}`), ['Done:1', 'Shipped:1']);
		assert.deepStrictEqual(board.groups.find(g => g.kind === 'In Progress')!.columns.map(c => `${c.status}:${c.cards.length}`), ['In Progress:0', 'In Review:1']);
		assert.strictEqual(board.hiddenRemovedCount, 1);
	});

	test('UI-61: a hidden status is not offered, but tickets in it keep its category and color', () => {
		const info = buildTicketStatusInfo([
			{ id: 'todo', label: 'Todo', category: 'Todo', color: '#818cf8' },
			{ id: 'review', label: 'Review', category: 'In Progress', color: '#fbbf24', hidden: true },
			{ id: 'done', label: 'Done', category: 'Done', color: '#34d399' }
		]);
		assert.deepStrictEqual(info.statuses, ['Todo', 'Done']);
		assert.deepStrictEqual([info.getCategory('Review'), info.getColor('Review'), info.hasStatus('review')], ['In Progress', '#fbbf24', true]);
	});

	test('UI-65: every ticket row has a status chip; no Status line gives an explicit "No status"', () => {
		const info = buildTicketStatusInfo(BUG);
		assert.deepStrictEqual(resolveTicketStatusChip('Shipped', info), { text: 'Shipped', category: 'Done', tooltip: 'Status: Shipped (Done)' });
		assert.deepStrictEqual(resolveTicketStatusChip(' Done ', DEFAULT_TICKET_STATUS_INFO), { text: 'Done', category: 'Done', tooltip: 'Status: Done (Done)' });
		for (const missing of [undefined, '', '   ']) {
			const chip = resolveTicketStatusChip(missing, info);
			assert.strictEqual(chip.text, NO_STATUS_CHIP_TEXT);
			assert.strictEqual(chip.category, undefined);
			assert.ok(/no Status line/.test(chip.tooltip));
		}
	});
});
