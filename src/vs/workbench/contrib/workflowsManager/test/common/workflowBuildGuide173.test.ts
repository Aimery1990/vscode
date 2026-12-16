/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { displayExpression, WHAT_I_ADDED_HEADING, WORKFLOW_BUILD_GUIDANCE, WORKFLOW_BUILD_GUIDE } from '../../common/workflowAiCanvas.js';

/**
 * CI-173 (ANYAG-0764): the always-sent building rules stay short; the details (tickets first, permissions, limits) are
 * in the build guide that anyagent_get_workflow_context returns. A Display card written as text with {variables} runs.
 */
suite('CI-173 builder diet', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the always-sent rules are short and keep the rules every build needs', () => {
		assert.ok(WORKFLOW_BUILD_GUIDANCE.length < 2600, `${WORKFLOW_BUILD_GUIDANCE.length} characters`);
		assert.match(WORKFLOW_BUILD_GUIDANCE, /create a workflow ticket \(anyagent_create_ticket, ticket_type "workflow"\), then build in it/);
		assert.match(WORKFLOW_BUILD_GUIDANCE, /build_guide/);
		assert.match(WORKFLOW_BUILD_GUIDANCE, /Create Tickets card from a template/);
		assert.ok(WORKFLOW_BUILD_GUIDANCE.includes(`word for word: ${WHAT_I_ADDED_HEADING}`));
	});

	test('the build guide holds the details: tickets first, documents from templates, permissions, limits, provider', () => {
		for (const re of [/prefer tickets/, /wfTicketType/, /wfTicketParams/, /user_said/, /permissions_not_granted/, /stop_and_ask_the_user/, /limits_reason/, /agentMaxSteps \(default 40\)/, /leave targetProvider \/ targetModel out/, /f-string/]) {
			assert.match(WORKFLOW_BUILD_GUIDE, re);
		}
	});

	test('a Display card: an expression stays an expression, text with {variables} becomes an f-string', () => {
		assert.strictEqual(displayExpression('{row_count}'), 'row_count');
		assert.strictEqual(displayExpression('train_log[-5:]'), 'train_log[-5:]');
		assert.strictEqual(displayExpression('len(items) if items else 0'), 'len(items) if items else 0');
		assert.strictEqual(displayExpression('{a} + {b}'), 'a + b');
		assert.strictEqual(displayExpression('Starting V-Model process for: {project_name}'), 'f"Starting V-Model process for: {project_name}"');
		assert.strictEqual(displayExpression('Created {spec_ticket}'), 'f"Created {spec_ticket}"');
		assert.strictEqual(displayExpression('已创建 {ticket}'), 'f"已创建 {ticket}"');
		assert.strictEqual(displayExpression('f"Done {x}"'), 'f"Done {x}"');
	});
});
