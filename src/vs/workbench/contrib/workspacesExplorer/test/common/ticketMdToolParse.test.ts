/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { parseTicketMdForTools } from '../../common/ticketMdToolParse.js';

/** A real ticket.md shape: the top-level keys follow the Self Defined Data section without a new `###` heading. */
const IND = '  ';
const TICKET_MD = `# ANYAG-0042

## Overview

- **Workspace ID**: ANYAG-0000
- **Ticket ID**: ANYAG-0042
- **Ticket Type**: task
- **Type Definition**: A task.

### Profile Data
- **Created By**: User
- **Created At**: 2026-11-27 12:16
- **Last Updated By**: User

### Self Defined Data (If any)
- **Self Defined Data Structure**: .agents/entity_type/task.yaml
- **Self Defined Data Value**:
${IND}- **Notes**: my note
${IND}- **Amount**: 42

- **Current AI Agent**: Coder
- **Status**: Blocked
- **Priority**: High
- **Labels**: Dev, Verify
- **Parent Path**: /ANYAG-0040
- **Ego MDs Paths**:
${IND}- [ticket.md](.agents/ticket.md)

### Link
- **Link To**: ANYAG-0001
- **Linked By**: None
`;

suite('AI tools read a ticket\'s status, priority and custom fields (CI-49)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('status / priority / agent come from the top-level lines after Self Defined Data, not from the custom fields; a legacy Parent Path line is not read (CI-126)', () => {
		const p = parseTicketMdForTools(TICKET_MD);
		assert.deepStrictEqual([p.status, p.priority, p.currentAiAgent, p.linkTo, p.linkedBy], ['Blocked', 'High', 'Coder', 'ANYAG-0001', 'None']);
		assert.ok(!JSON.stringify(p).includes('/ANYAG-0040'), 'the legacy Parent Path value is in no parsed field (not even Profile Data)');
		assert.deepStrictEqual(p.selfDefinedData, { Notes: 'my note', Amount: '42' }, 'only the indented values are custom fields');
		assert.deepStrictEqual(p.labels, ['Dev', 'Verify']);
		assert.deepStrictEqual(p.profileData, { 'Created By': 'User', 'Created At': '2026-11-27 12:16', 'Last Updated By': 'User' });
	});

	test('a custom field named like a top-level key stays a custom field when indented', () => {
		const p = parseTicketMdForTools(TICKET_MD.replace('  - **Amount**: 42', '  - **Status**: custom value'));
		assert.deepStrictEqual([p.status, p.selfDefinedData.Status], ['Blocked', 'custom value']);
	});

	test('a ticket without Self Defined Data: the top-level keys end Profile Data', () => {
		const md = TICKET_MD.replace(/### Self Defined Data[\s\S]*?\n\n/, '');
		const p = parseTicketMdForTools(md);
		assert.deepStrictEqual([p.status, p.priority, Object.keys(p.selfDefinedData).length, p.profileData.Status === undefined], ['Blocked', 'High', 0, true]);
	});
});
