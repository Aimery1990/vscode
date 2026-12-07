/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { templateContentHash } from '../../../customModules/common/templateSnapshot.js';
import { isSealedTicketStatus } from '../../../customModules/common/templateVersions.js';
import {
	CI94_DEFAULT_STATUS_DEFINITIONS, DEFAULT_STATUS_DEFINITIONS, ERROR_STATUS_DEFINITION, ICustomModule, LEGACY_DEFAULT_STATUS_DEFINITIONS
} from '../../../entityPersistence/common/entityPersistence.js';
import { defaultBlockedStatus, defaultCategoryOf } from '../../../workflowsManager/common/runCompletionStatus.js';
import { buildTemplateStatusUnion, DEFAULT_TICKET_STATUS_INFO, STATUS_FILTER_CATEGORY_ORDER } from '../../common/templateStatuses.js';
import { buildTicketBoard, countSubtasks } from '../../common/ticketBoardModel.js';
import { isBlockedSubtreeNode } from '../../common/ticketFailure.js';
import { evaluateCompletion } from '../../common/ticketCompletionRule.js';
import { canFollow, childOutcome } from '../../common/ticketFollowChildren.js';
import { groupStatusOptions, resolveEffectiveStatusOptions } from '../../common/ticketStatusPicker.js';
import { FINISHED_CATEGORIES, parseHiddenCategories, resolveHiddenCategories } from '../../common/ticketVisibility.js';
import { inferStatusCategory, STATUS_CATEGORIES, STATUS_CATEGORY_COLORS } from '../../common/workspaceLifecycle.js';
import { ITicketSubtreeNode } from '../../common/ticketSubtreeCount.js';

const tpl = (extra: Partial<ICustomModule> = {}): ICustomModule => ({ id: 'x', name: 'X', color: '#06b6d4', fields: [{ id: 'title', label: 'Title', type: 'text' }], ...extra });

suite('Error status category (CI-104)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('every category list has Error after Blocked, with its own rose color (not the Blocked red)', () => {
		assert.deepStrictEqual([...STATUS_CATEGORIES], ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Archived', 'Removed']);
		assert.deepStrictEqual([...STATUS_FILTER_CATEGORY_ORDER], ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Removed', 'Archived']);
		assert.strictEqual(STATUS_CATEGORY_COLORS['Error'].text, '#e11d48');
		assert.notStrictEqual(STATUS_CATEGORY_COLORS['Error'].text, STATUS_CATEGORY_COLORS['Blocked'].text);
		const others = STATUS_CATEGORIES.filter(c => c !== 'Error').map(c => STATUS_CATEGORY_COLORS[c].text);
		assert.ok(!others.includes(STATUS_CATEGORY_COLORS['Error'].text));
	});

	test('inferCategory: "error" / "fail" / "failed" names are Error; Blocked names stay Blocked', () => {
		for (const name of ['Error', 'error', 'Errored', 'Failed', 'failed', 'Fail', 'Run failed', 'Test Failed']) {
			assert.strictEqual(inferStatusCategory(name), 'Error', name);
		}
		for (const name of ['Blocked', 'On Hold', 'Paused', 'Waiting', 'Rejected', 'Issue']) {
			assert.strictEqual(inferStatusCategory(name), 'Blocked', name);
		}
		assert.strictEqual(inferStatusCategory('Completed'), 'Done');
		assert.strictEqual(inferStatusCategory('Interrupted'), 'Todo');
		assert.strictEqual(inferStatusCategory('In Progress'), 'In Progress');
		assert.strictEqual(inferStatusCategory('Archived'), 'Archived');
	});

	test('not sealed: an Error ticket still gets template hints and bulk updates', () => {
		assert.strictEqual(isSealedTicketStatus('Error', DEFAULT_STATUS_DEFINITIONS), false);
		assert.strictEqual(isSealedTicketStatus('Error', undefined), false);
		assert.strictEqual(isSealedTicketStatus('Oops', [{ id: 'oops', label: 'Oops', color: '#e11d48', category: 'Error' }]), false);
	});

	test('completion (CI-75 / CI-86 / CI-62): an Error child counts as failed, like Blocked; an Error ticket may still change automatically', () => {
		assert.strictEqual(childOutcome({ statusCategory: 'Error' }), 'failed');
		assert.strictEqual(childOutcome({ statusCategory: 'Blocked' }), 'failed');
		assert.strictEqual(childOutcome({ statusCategory: 'Error', independent: true }), 'ignored');
		const failed = evaluateCompletion({ ownRun: { state: 'passed' }, followChildren: true, children: [{ id: 'C-1', outcome: 'failed' }, { id: 'C-2', outcome: 'success' }] });
		assert.strictEqual(failed.result, 'blocked');
		const fixed = evaluateCompletion({ ownRun: { state: 'passed' }, followChildren: true, children: [{ id: 'C-1', outcome: 'success' }, { id: 'C-2', outcome: 'success' }] });
		assert.strictEqual(fixed.result, 'done');
		assert.strictEqual(canFollow('task', 'Error'), true);
		// an Error child is not done
		assert.deepStrictEqual(countSubtasks([{ category: 'Done', removed: false }, { category: 'Error', removed: false }]), { done: 1, total: 2 });
		// UI-34: an Error descendant is a problem like a Blocked one
		assert.strictEqual(isBlockedSubtreeNode({ category: 'Error', removed: false } as unknown as ITicketSubtreeNode), true);
	});

	test('run completion defaults do not change: "On unsuccessful run" is still the Blocked status', () => {
		assert.strictEqual(defaultCategoryOf('failure'), 'Blocked');
		assert.strictEqual(defaultBlockedStatus(DEFAULT_TICKET_STATUS_INFO), 'Blocked');
	});

	test('tree filter: Error is visible by default and not hidden by "Hide Done, Archived & Removed"', () => {
		assert.strictEqual(parseHiddenCategories(undefined).has('Error'), false);
		assert.ok(!FINISHED_CATEGORIES.includes('Error'));
		assert.strictEqual(resolveHiddenCategories(undefined, true).has('Error'), false);
		assert.ok(parseHiddenCategories('["Error"]').has('Error'));
		// the filter union lists Error (from the borrowed default) in its own category
		const union = buildTemplateStatusUnion([{ name: 'X (global)', statuses: undefined }]);
		assert.ok(union.statuses.includes('Error'), JSON.stringify(union.statuses));
		assert.strictEqual(union.getCategory('Error'), 'Error');
	});

	test('status options and board: an Error status is grouped under Error with its color', () => {
		const eff = resolveEffectiveStatusOptions([{ label: 'Todo', category: 'Todo' }, { label: 'Blocked', category: 'Blocked' }, { label: 'Error', category: 'Error' }]);
		const groups = groupStatusOptions(eff.options, 'Error');
		assert.deepStrictEqual(groups.map(g => g.category), ['Todo', 'Blocked', 'Error']);
		assert.strictEqual(groups[2].color, '#e11d48');
		// the board shows an Error group only when the lifecycle has an Error status
		const lifecycle = (statuses: string[]) => ({ statuses, getCategory: (s: string | undefined) => inferStatusCategory(s || '') });
		const kinds = (statuses: string[]) => buildTicketBoard([], lifecycle(statuses), { showRemoved: false }).groups.map(g => g.kind);
		assert.ok(kinds(['Todo', 'Error']).includes('Error'));
		assert.ok(!kinds(['Todo', 'Blocked']).includes('Error'));
	});

	test('defaults: Error (id error, rose, category Error) before Removed and Archived everywhere', () => {
		assert.deepStrictEqual(ERROR_STATUS_DEFINITION, { id: 'error', label: 'Error', color: '#e11d48', category: 'Error' });
		assert.deepStrictEqual(DEFAULT_STATUS_DEFINITIONS.map(s => s.label), ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Removed', 'Archived']);
		assert.deepStrictEqual(DEFAULT_STATUS_DEFINITIONS[4], ERROR_STATUS_DEFINITION);
		assert.deepStrictEqual([...DEFAULT_TICKET_STATUS_INFO.statuses], ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Removed', 'Archived']);
		assert.strictEqual(DEFAULT_TICKET_STATUS_INFO.getCategory('Error'), 'Error');
		assert.strictEqual(DEFAULT_TICKET_STATUS_INFO.getCategory('error'), 'Error');
	});

	test('hash rules: the pre-CI-94, CI-94 and current default lists all count as "no statuses" (no new version, no hint)', () => {
		const none = templateContentHash(tpl());
		assert.strictEqual(templateContentHash(tpl({ statuses: [...DEFAULT_STATUS_DEFINITIONS] })), none);
		assert.strictEqual(templateContentHash(tpl({ statuses: [...CI94_DEFAULT_STATUS_DEFINITIONS] })), none);
		assert.strictEqual(templateContentHash(tpl({ statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS] })), none);
		assert.deepStrictEqual(CI94_DEFAULT_STATUS_DEFINITIONS.map(s => s.id), ['todo', 'in_progress', 'done', 'blocked', 'removed', 'archived']);
		// a custom lifecycle with Error is content
		const custom = [{ id: 'open', label: 'Open', color: '#fff', category: 'Todo' as const }];
		assert.notStrictEqual(templateContentHash(tpl({ statuses: [...custom, { ...ERROR_STATUS_DEFINITION }] })), templateContentHash(tpl({ statuses: custom })));
	});
});
