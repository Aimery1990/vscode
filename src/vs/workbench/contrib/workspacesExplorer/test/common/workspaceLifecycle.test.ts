/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { readTicketLabels, readTicketStatus, readTopLevelMetadata, setCurrentAiAgentLine, setTicketLabelsLine, setTicketStatusLine, upsertWorkspaceMetadata } from '../../common/workspaceLifecycle.js';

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

	test('upsert replaces both places of existing lifecycle lines', () => {
		const out = upsertWorkspaceMetadata(WORKSPACE_TICKET, 'Ticket Statuses', 'Todo, Done, Removed');
		const lines = out.split('\n');
		assert.ok(lines.includes('- **Ticket Statuses**: Todo, Done, Removed'));
		assert.ok(lines.includes('  - **Ticket Statuses**: Todo, Done, Removed'));
		assert.strictEqual(out.split('Todo, In Progress, Done, Blocked, Removed').length, 1);
		assert.strictEqual(lines.length, WORKSPACE_TICKET.split('\n').length);
	});

	test('upsert adds a missing key in both places', () => {
		const out = upsertWorkspaceMetadata(WORKSPACE_TICKET, 'Ticket Labels', '[]');
		const lines = out.split('\n');
		assert.strictEqual(lines[lines.indexOf('- **Removed Status**: Removed') + 1], '- **Ticket Labels**: []');
		assert.strictEqual(lines[lines.indexOf('  - **Removed Status**: Removed') + 1], '  - **Ticket Labels**: []');
		assert.strictEqual(readTopLevelMetadata(out, 'Ticket Labels'), '[]');
		// the ticket's own status is untouched
		assert.strictEqual(readTicketStatus(out), 'Todo');
	});

	test('upsert into a ticket without lifecycle lines and an empty Self Defined Data Value', () => {
		const text = ['### Profile Data', '- **Created By**: User', '- **Last Updated At**: x', '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**: None', '', '- **Status**: Todo'].join('\n');
		const out = upsertWorkspaceMetadata(text, 'Ticket Labels', '[]').split('\n');
		assert.deepStrictEqual(out, ['### Profile Data', '- **Created By**: User', '- **Ticket Labels**: []', '- **Last Updated At**: x', '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', '  - **Ticket Labels**: []', '', '- **Status**: Todo']);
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

	test('setCurrentAiAgentLine (UI-98): replaces the line, adds it before Status when missing, None when cleared', () => {
		const md = '# T\n\n- **Current AI Agent**: None\n- **Status**: Todo\n';
		assert.strictEqual(setCurrentAiAgentLine(md, 'Coder'), '# T\n\n- **Current AI Agent**: Coder\n- **Status**: Todo\n');
		assert.strictEqual(setCurrentAiAgentLine(setCurrentAiAgentLine(md, 'Coder'), ''), md);
		assert.strictEqual(setCurrentAiAgentLine('# T\n- **Status**: Todo\n', 'A\nB'), '# T\n- **Current AI Agent**: A B\n- **Status**: Todo\n');
		assert.strictEqual(setCurrentAiAgentLine('# T', 'X'), '# T\n- **Current AI Agent**: X');
	});
});
