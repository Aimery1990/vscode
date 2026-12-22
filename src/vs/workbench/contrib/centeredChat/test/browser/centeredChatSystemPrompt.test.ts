/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { AGENT_TOOLS } from '../../../aiAgent/common/agentToolRegistry.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CenteredChatWidget } from '../../browser/centeredChatWidget.js';

suite('Agent Central system prompt: tickets are named by ID or Ticket Path, no parent_path (CI-126)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const prompt = (CenteredChatWidget as unknown as { readonly ANYAGENT_SYSTEM_PROMPT: string }).ANYAGENT_SYSTEM_PROMPT;

	test('no parent_path parameter is taught; the Ticket Path, parent_ticket and moveTicket are', () => {
		assert.ok(prompt.length > 1000);
		assert.ok(!/'parent_path':|parent_path:/.test(prompt), 'parent_path is never taught as a parameter');
		assert.match(prompt, /the tools have no 'parent_path' parameter/);
		assert.match(prompt, /pass the Ticket Path as 'ticket_id' \(e\.g\. ticket_id: "FNDJ1-0006\/FNDJ1-0001"\)/);
		// CI-22 / CI-111: said once, in the tool's own short line (CI-218: the tool's description, not the system prompt)
		assert.match(AGENT_TOOLS.find(t => t.id === 'anyagent_create_ticket')!.use, /^Create a ticket of any type .* as a child of a given ticket \(parent_ticket: its ID or Ticket Path\) or at the workspace root \('\/'\)/);
		assert.match(prompt, /use anyagent_move_ticket \(target_parent_id\)/);
	});
});
