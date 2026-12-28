/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentCentralRepeatedReads, isAgentCentralReadTool } from '../../common/agentCentralRepeatReads.js';
import { agentCentralStepLimitMessage } from '../../common/agentCentralHistory.js';

/*
 * CI-167 (ANYAG-0744): Agent Central building a workflow: a repeated read (same tool, same arguments, nothing changed
 * since) is not run again; once it builds, the limit message says what is saved and to say continue.
 */
suite('CI-167 Agent Central repeated reads and the limit message while building', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('read tools; a repeated read is refused once, runs the third time; a change call resets', () => {
		assert.ok(isAgentCentralReadTool('anyagent_list_custom_modules') && isAgentCentralReadTool('anyagent_get_workflow'));
		assert.ok(!isAgentCentralReadTool('anyagent_edit_workflow'));
		const r = new AgentCentralRepeatedReads();
		assert.strictEqual(r.check('anyagent_list_custom_modules', { module_id: 'v-doc', workspace_id: 'SYN' }, 1), undefined);
		r.done('anyagent_list_custom_modules');
		// another argument (or order) is another read; the same arguments in another order are the same read
		assert.strictEqual(r.check('anyagent_list_custom_modules', { module_id: 'other' }, 2), undefined);
		assert.match(r.check('anyagent_list_custom_modules', { workspace_id: 'SYN', module_id: 'v-doc' }, 3)!, /^Not run again: you already called anyagent_list_custom_modules with the same arguments at step 1/);
		assert.strictEqual(r.check('anyagent_list_custom_modules', { workspace_id: 'SYN', module_id: 'v-doc' }, 4), undefined);
		// a change makes earlier reads stale
		const r2 = new AgentCentralRepeatedReads();
		r2.check('anyagent_get_workflow', { ticket_id: 'SYN-0001' }, 1);
		r2.done('anyagent_get_workflow');
		r2.done('anyagent_edit_workflow');
		assert.strictEqual(r2.check('anyagent_get_workflow', { ticket_id: 'SYN-0001' }, 3), undefined);
		// change tools are never refused
		assert.strictEqual(r2.check('anyagent_edit_workflow', { ticket_id: 'SYN-0001' }, 4), undefined);
	});

	test('while it builds, the limit message says what is saved and offers to continue', () => {
		const r = new AgentCentralRepeatedReads();
		assert.strictEqual(r.isBuilding, false);
		r.done('anyagent_edit_workflow');
		assert.strictEqual(r.isBuilding, true);
		const m = agentCentralStepLimitMessage(300, true);
		assert.match(m, /I stopped after 300 steps/);
		assert.match(m, /What I built so far is saved/);
		assert.match(m, /Say "continue"/);
	});
});
