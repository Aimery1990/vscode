/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { addTicketPathToTag, buildTicketFocusPrompt, describeTicketContextMismatch, IChatTicketFocus, stripPrefilledContextTag } from '../../common/chatTicketContext.js';

suite('Agent Central keeps the exact ticket of the page it was opened from (CI-53)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const focus: IChatTicketFocus = { workspaceId: 'ANYAG-0000', ticketId: 'ANYAG-0003', ticketPath: '/ANYAG-0001/ANYAG-0003' };

	test('the tag the ticket page pre-fills is removed, so the value picked in the context box is not dropped', () => {
		const prefilled = '[Workspace: ANYAG-0000 | Ticket: ANYAG-0003 | Target: /Attributes/Status] ';
		assert.strictEqual(stripPrefilledContextTag(prefilled.trim(), 'ANYAG-0003'), '');
		assert.strictEqual(stripPrefilledContextTag(`${prefilled}set it to In Progress`, 'ANYAG-0003'), 'set it to In Progress');
		// another ticket's tag (typed by the user) and plain text stay
		assert.strictEqual(stripPrefilledContextTag('[Ticket: ANYAG-0001] read it', 'ANYAG-0003'), '[Ticket: ANYAG-0001] read it');
		assert.strictEqual(stripPrefilledContextTag('set status', 'ANYAG-0003'), 'set status');
		assert.strictEqual(stripPrefilledContextTag(prefilled, undefined), prefilled);
	});

	test('the tag names the ticket\'s exact folder path', () => {
		assert.strictEqual(
			addTicketPathToTag('[Workspace: ANYAG-0000 | Ticket: ANYAG-0003 | Target: /Attributes/Status | Proposed Value: In Progress]\nPlease update \'Status\' to the proposed value.', focus),
			'[Workspace: ANYAG-0000 | Ticket: ANYAG-0003 | Ticket Path: /ANYAG-0001/ANYAG-0003 | Target: /Attributes/Status | Proposed Value: In Progress]\nPlease update \'Status\' to the proposed value.'
		);
		const once = addTicketPathToTag('[Ticket: ANYAG-0003] x', focus);
		assert.strictEqual(addTicketPathToTag(once, focus), once, 'added once');
		assert.strictEqual(addTicketPathToTag('[Ticket: ANYAG-0001] x', focus), '[Ticket: ANYAG-0001] x', 'only for the focused ticket');
		assert.strictEqual(addTicketPathToTag('no tag', focus), 'no tag');
	});

	test('the system prompt pins the conversation to the ticket and forbids its parent', () => {
		const p = buildTicketFocusPrompt(focus);
		assert.ok(p.includes('EXACTLY ticket ANYAG-0003'));
		assert.ok(p.includes('ticket_id \'/ANYAG-0001/ANYAG-0003\''));
		assert.ok(p.includes('NEVER read or change its parent ANYAG-0001'));
		assert.strictEqual(buildTicketFocusPrompt(undefined), '');
	});

	test('a tool call on another ticket than the context is flagged', () => {
		assert.strictEqual(describeTicketContextMismatch('anyagent_update_ticket', { ticket_id: 'ANYAG-0003' }, focus), undefined);
		assert.strictEqual(describeTicketContextMismatch('anyagent_update_ticket', { ticket_id: '/ANYAG-0001/ANYAG-0003' }, focus), undefined);
		assert.strictEqual(describeTicketContextMismatch('anyagent_get_ticket_data', { ticket_id: 'ANYAG-0001' }, focus), 'This call targets ANYAG-0001, not the ticket in context ANYAG-0003 (/ANYAG-0001/ANYAG-0003).');
		assert.ok(describeTicketContextMismatch('anyagent_manage_links', { source_ticket_ids: ['ANYAG-0001'] }, focus));
		assert.strictEqual(describeTicketContextMismatch('anyagent_query_workspace_tree', { parent_ticket_id: 'ANYAG-0001' }, focus), undefined);
		assert.strictEqual(describeTicketContextMismatch('anyagent_update_ticket', { ticket_id: 'ANYAG-0001' }, undefined), undefined);
	});
});
