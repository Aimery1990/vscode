/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildTicketRelationChips, markTicketRelationChipOtherWorkspace, ticketRelationChipTooltip } from '../../browser/ticketRelationChips.js';
import { NO_TICKET_MENTIONS_ATTRIBUTE } from '../../browser/ticketMentionChips.js';

suite('Ticket relation chips (UI-106)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Depends On, Link To and Linked By: the same chip (ID only), invalid greyed with its label, no mentions inside', () => {
		const shapes = ['Depends On', 'Link To', 'Linked By'].map(field => {
			const { element, chips } = buildTicketRelationChips([{ id: 'A-0001', title: 'First' }, { id: 'A-0002', invalid: true }], field);
			assert.ok(element.hasAttribute(NO_TICKET_MENTIONS_ATTRIBUTE));
			assert.deepStrictEqual(chips.map(c => c.id), ['A-0001'], 'only valid entries are clickable chips');
			const [valid, invalid] = Array.from(element.children) as HTMLElement[];
			assert.strictEqual(valid.textContent, 'A-0001');
			assert.strictEqual(valid.title, 'A-0001 · First');
			assert.strictEqual(valid.getAttribute('role'), 'link');
			assert.strictEqual(invalid.getAttribute('data-invalid-ticket-id'), 'A-0002');
			assert.strictEqual(invalid.getAttribute('data-ticket-id'), null, 'an invalid entry opens nothing');
			assert.strictEqual(Array.from(invalid.children).find(c => c.classList.contains('ticket-relation-invalid-label'))?.textContent, 'Invalid');
			return [element.className, valid.className, invalid.className];
		});
		assert.deepStrictEqual(shapes[0], ['ticket-relation-chips', 'ticket-relation-chip', 'ticket-relation-chip ticket-relation-invalid']);
		assert.deepStrictEqual(shapes[1], shapes[0]);
		assert.deepStrictEqual(shapes[2], shapes[0]);
		assert.strictEqual(buildTicketRelationChips([], 'Link To').element.textContent, 'None');
	});

	test('another workspace: a muted code after the ID and the workspace in the tooltip (once)', () => {
		const { chips } = buildTicketRelationChips([{ id: 'B-0001' }], 'Link To');
		const chip = chips[0].chip;
		markTicketRelationChipOtherWorkspace(chip, 'B', 'Bee (B)', 'Other');
		markTicketRelationChipOtherWorkspace(chip, 'B', 'Bee (B)', 'Other');
		assert.strictEqual(chip.getAttribute('data-other-workspace'), 'B');
		assert.strictEqual(Array.from(chip.children).filter(c => c.classList.contains('ticket-relation-chip-workspace')).length, 1);
		assert.strictEqual(chip.textContent, 'B-0001B');
		assert.strictEqual(chip.title, 'B-0001 · Other\nIn workspace Bee (B)');
		assert.strictEqual(ticketRelationChipTooltip('C-1'), 'C-1');
	});
});
