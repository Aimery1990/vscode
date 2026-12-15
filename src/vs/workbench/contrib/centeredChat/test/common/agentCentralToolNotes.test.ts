/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { toolNotesSection, userNotesFromToolResult } from '../../common/agentCentralToolNotes.js';

suite('CI-169 Agent Central shows what tools did for the user', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('granted and not granted permissions become plain sentences; tell_the_user is kept; the model instruction is not shown', () => {
		const text = JSON.stringify({
			done: ['x'],
			permissions_granted: [{ node: 'n1', card: 'Update Status', permission: 'tickets.change', label: 'Change tickets', because: 'the goal says "change its status"', agentScope: 'workspace' }],
			permissions_not_granted: [{ node: 'n2', card: 'Clean Up', permission: 'tickets.delete', label: 'Delete tickets', because: 'the goal says "delete old tickets"' }],
			permissions_tell_the_user: 'List these under "What I added that you didn\'t mention": ...',
			tell_the_user: 'Installed Browser from the Market.'
		});
		assert.deepStrictEqual(userNotesFromToolResult(text), [
			'AI Agent card "Update Status": permission "Change tickets" ticked, because the goal says "change its status" ("Tickets the agent may change" set to "Whole workspace").',
			'AI Agent card "Clean Up" needs permission "Delete tickets" (the goal says "delete old tickets"). It was not ticked: press "Tick the missing permissions" on the card, or say in the chat that it is allowed.',
			'Installed Browser from the Market.'
		]);
	});

	test('not JSON, a list, or nothing for the user: no sentences', () => {
		assert.deepStrictEqual(userNotesFromToolResult('Success'), []);
		assert.deepStrictEqual(userNotesFromToolResult('[1,2]'), []);
		assert.deepStrictEqual(userNotesFromToolResult('{"done":[],"permissions_granted":[{"card":""}]}'), []);
		assert.deepStrictEqual(userNotesFromToolResult('{"tell_the_user":"  "}'), []);
	});

	test('the section lists each sentence once, numbered, one per line; empty when nothing', () => {
		assert.strictEqual(toolNotesSection([]), '');
		assert.strictEqual(toolNotesSection(['A.', 'B.', 'A.']), '**Done for you along the way:**\n1. A.\n2. B.');
	});
});
