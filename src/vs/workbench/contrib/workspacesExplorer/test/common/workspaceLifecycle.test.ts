/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { readTicketLabels, readTicketStatus, readTopLevelMetadata, setTicketLabelsLine, setTicketStatusLine, upsertWorkspaceMetadata } from '../../common/workspaceLifecycle.js';

const WORKSPACE_TICKET = [
	'# WS',
	'',
	'## Overview',
	'',
	'- **Workspace ID**: WS-0000',
	'',
	'### Profile Data',
	'- **Created By**: User',
	'- **Ticket Statuses**: Todo, In Progress, Done, Blocked, Removed',
	'- **Status Mapping**: {"Todo":"Todo","In Progress":"In Progress","Done":"Done","Blocked":"Blocked","Removed":"Removed"}',
	'- **Removed Status**: Removed',
	'- **Last Updated At**: 2026-11-27 12:16',
	'',
	'### Self Defined Data (If any)',
	'- **Self Defined Data Structure**: .agents/entity_type/workspace.yaml',
	'- **Self Defined Data Value**:',
	'  - **Ticket Statuses**: Todo, In Progress, Done, Blocked, Removed',
	'  - **Status Mapping**: {"Todo":"Todo","In Progress":"In Progress","Done":"Done","Blocked":"Blocked","Removed":"Removed"}',
	'  - **Removed Status**: Removed',
	'',
	'- **Current AI Agent**: None',
	'- **Status**: Todo',
	'- **Priority**: Medium',
	''
].join('\n');

suite('workspaceLifecycle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('CI-242: upsert writes the key once (Profile Data) and drops the old copy and the legacy status lines', () => {
		const withCopy = WORKSPACE_TICKET.replace('  - **Removed Status**: Removed', '  - **Removed Status**: Removed\n  - **Ticket Labels**: [{"name":"old"}]');
		const out = upsertWorkspaceMetadata(withCopy, 'Ticket Labels', '[]');
		const lines = out.split('\n');
		assert.strictEqual(lines.filter(l => l.includes('**Ticket Labels**')).length, 1);
		assert.strictEqual(lines[lines.indexOf('- **Created By**: User') + 1], '- **Ticket Labels**: []');
		assert.strictEqual(readTopLevelMetadata(out, 'Ticket Labels'), '[]');
		assert.ok(!/Ticket Statuses|Status Mapping|Removed Status/.test(out), 'legacy status lines are dropped');
		assert.ok(lines.includes('- **Self Defined Data Value**: None'), 'the emptied value list reads None');
		// the ticket's own status is untouched
		assert.strictEqual(readTicketStatus(out), 'Todo');
	});

	test('upsert replaces an existing top-level line in place', () => {
		const once = upsertWorkspaceMetadata(WORKSPACE_TICKET, 'Ticket Labels', '[]');
		const twice = upsertWorkspaceMetadata(once, 'Ticket Labels', '[{"name":"bug"}]');
		assert.strictEqual(twice.split('\n').length, once.split('\n').length);
		assert.strictEqual(readTopLevelMetadata(twice, 'Ticket Labels'), '[{"name":"bug"}]');
	});

	test('upsert into a ticket without lifecycle lines and an empty Self Defined Data Value', () => {
		const text = ['### Profile Data', '- **Created By**: User', '- **Last Updated At**: x', '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**: None', '', '- **Status**: Todo'].join('\n');
		const out = upsertWorkspaceMetadata(text, 'Ticket Labels', '[]').split('\n');
		assert.deepStrictEqual(out, ['### Profile Data', '- **Created By**: User', '- **Ticket Labels**: []', '- **Last Updated At**: x', '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**: None', '', '- **Status**: Todo']);
	});

	test('ticket status and labels lines', () => {
		const ticket = ['- **Self Defined Data Value**:', '  - **Status**: custom', '', '- **Status**: Doing', '- **Priority**: High', '- **Parent Path**: x'].join('\n');
		assert.strictEqual(readTicketStatus(ticket), 'Doing');
		const migrated = setTicketStatusLine(ticket, 'In Progress')!;
		assert.ok(migrated.includes('  - **Status**: custom'));
		assert.ok(migrated.includes('\n- **Status**: In Progress\n'));
		assert.strictEqual(setTicketStatusLine('no status', 'x'), undefined);

		assert.deepStrictEqual(readTicketLabels(ticket), []);
		const withLabels = setTicketLabelsLine(ticket, ['bug', 'ui']);
		assert.deepStrictEqual(withLabels.split('\n').slice(4, 6), ['- **Priority**: High', '- **Labels**: bug, ui']);
		assert.deepStrictEqual(readTicketLabels(withLabels), ['bug', 'ui']);
		const cleared = setTicketLabelsLine(withLabels, []);
		assert.ok(cleared.includes('- **Labels**: None'));
		assert.deepStrictEqual(readTicketLabels(cleared), []);
		// an indented custom field named Labels is not the ticket's labels
		assert.deepStrictEqual(readTicketLabels('  - **Labels**: a'), []);
		// CRLF is preserved
		assert.ok(setTicketLabelsLine('- **Priority**: Low\r\n', ['a']).includes('- **Priority**: Low\r\n- **Labels**: a'));
	});
});
