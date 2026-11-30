/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ARCHIVED_STATUS_DEFINITION, DEFAULT_STATUS_DEFINITIONS, ICustomModule, LEGACY_DEFAULT_STATUS_DEFINITIONS } from '../../../entityPersistence/common/entityPersistence.js';
import { createDefaultCategoryMap, DEFAULT_WORKSPACE_STATUSES, DEFAULT_WORKSPACE_STATUS_MAPPING } from '../../../workspacesExplorer/common/workspaceLifecycle.js';
import { templateContentHash } from '../../common/templateSnapshot.js';
import { templateStatuses } from '../../common/templateMergeRows.js';
import { isSealedTicketStatus } from '../../common/templateVersions.js';

const tpl = (extra: Partial<ICustomModule> = {}): ICustomModule => ({ id: 'x', name: 'X', color: '#06b6d4', fields: [{ id: 'title', label: 'Title', type: 'text' }], ...extra });

suite('the Archived status is always there (CI-94)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a new template\'s lifecycle ends with Archived, spelled like xxx.yaml', () => {
		assert.deepStrictEqual(DEFAULT_STATUS_DEFINITIONS.map(s => s.id), ['todo', 'in_progress', 'done', 'blocked', 'removed', 'archived']);
		assert.deepStrictEqual(DEFAULT_STATUS_DEFINITIONS[5], { id: 'archived', label: 'Archived', color: '#38bdf8', category: 'Archived' });
		assert.deepStrictEqual(ARCHIVED_STATUS_DEFINITION, DEFAULT_STATUS_DEFINITIONS[5]);
		// a template without statuses uses it too
		assert.deepStrictEqual(templateStatuses(tpl()).map(s => s.id).pop(), 'archived');
		// Archived is a closed status (sealed tickets: no template hint, not in bulk updates)
		assert.strictEqual(isSealedTicketStatus('Archived', DEFAULT_STATUS_DEFINITIONS), true);
	});

	test('a new workspace\'s lifecycle has Archived last, mapped to the Archived category', () => {
		assert.deepStrictEqual([...DEFAULT_WORKSPACE_STATUSES], ['Todo', 'In Progress', 'Done', 'Blocked', 'Removed', 'Archived']);
		assert.strictEqual(DEFAULT_WORKSPACE_STATUS_MAPPING['Archived'], 'Archived');
		assert.deepStrictEqual(createDefaultCategoryMap()['Archived'], ['Archived']);
	});

	test('existing content hashes do not move; the defaults written out by the designer are no change', () => {
		assert.strictEqual(templateContentHash(tpl({ statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS] })), templateContentHash(tpl()));
		// the designer writes the default lifecycle out when it saves: not a change (no new version from opening + saving)
		assert.strictEqual(templateContentHash(tpl({ statuses: [...DEFAULT_STATUS_DEFINITIONS] })), templateContentHash(tpl()));
		assert.notStrictEqual(templateContentHash(tpl({ statuses: [...LEGACY_DEFAULT_STATUS_DEFINITIONS, { id: 'later', label: 'Later', color: '#fff', category: 'Todo' }] })), templateContentHash(tpl()));
	});
});
