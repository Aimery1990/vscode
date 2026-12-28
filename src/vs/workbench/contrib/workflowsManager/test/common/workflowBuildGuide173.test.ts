/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits, cardOpAliases, displayExpression, WHAT_I_ADDED_HEADING, WORKFLOW_BUILD_GUIDANCE, WORKFLOW_BUILD_GUIDE } from '../../common/workflowAiCanvas.js';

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
		for (const re of [/prefer tickets/, /wfTicketType/, /wfTicketParams/, /user_said/, /permissions_not_granted/, /stop_and_ask_the_user/, /limits_reason/, /on AI Agent cards leave agentTimeLimitSec, agentMaxSteps and agentMaxTokens out/, /leave targetProvider \/ targetModel out/, /f-string/]) {
			assert.match(WORKFLOW_BUILD_GUIDE, re);
		}
	});

	test('a card written with label / config (the template tool\'s words) is read as title / settings', () => {
		assert.deepStrictEqual(cardOpAliases({ type: 'prompt', label: 'Write', config: { defaultContent: 'x' } }), { type: 'prompt', label: 'Write', config: { defaultContent: 'x' }, title: 'Write', settings: { defaultContent: 'x' } });
		assert.deepStrictEqual(cardOpAliases({ type: 'prompt', title: 'T', settings: { a: 1 }, config: { b: 2 } }), { type: 'prompt', title: 'T', settings: { a: 1 }, config: { b: 2 } });
	});

	test('add_node with a card given label / config keeps its title and its text', () => {
		const data = { nodes: [{ id: 'start', type: 'circle', x: 200, y: 40, width: 64, height: 64, label: 'Start' }], links: [] };
		const r = applyWorkflowEdits(data, [{ op: 'add_node', id: 'a', title: 'A', cards: [{ type: 'prompt', label: 'Write Spec', config: { defaultContent: 'Write about {project}' } }] }], { newId: p => `${p}_x` });
		assert.ok(r.ok, r.error);
		const comp = (r.data!.nodes.find(n => n.id === 'a')!.pipeline as { component: Record<string, unknown> }[])[0].component;
		assert.strictEqual(comp.label, 'Write Spec');
		assert.strictEqual(comp.defaultContent, 'Write about {project}');
	});

	test('a model the AI picked itself is left out; the user\'s named model is kept', () => {
		const data = { nodes: [{ id: 'start', type: 'circle', x: 200, y: 40, width: 64, height: 64, label: 'Start' }], links: [] };
		const mine = { type: 'ai_agent', title: 'Mine', settings: { agentGoal: 'x', targetProvider: 'openai', targetModel: 'gpt-4o' }, user_said: 'create templates as needed' };
		const named = { type: 'ai_agent', title: 'Named', settings: { agentGoal: 'y', targetProvider: 'anthropic', targetModel: 'claude-x' }, user_said: 'use claude-x for this step' };
		const prompt = { type: 'prompt', title: 'Prompt', settings: { defaultContent: 'z', targetProvider: 'openai' } };
		const r = applyWorkflowEdits(data, [{ op: 'add_node', id: 'a', title: 'A', cards: [mine, named, prompt] }], { newId: p => `${p}_x` });
		assert.ok(r.ok, r.error);
		const comps = (r.data!.nodes.find(n => n.id === 'a')!.pipeline as { component: Record<string, unknown> }[]).map(p => p.component);
		assert.strictEqual(comps[0].targetProvider ?? '', '');
		assert.strictEqual(comps[0].targetModel ?? '', '');
		assert.strictEqual(comps[1].targetModel, 'claude-x');
		assert.match(String(r.created.cards[0].model), /user's own model/);
		assert.strictEqual(r.created.cards[1].model, undefined);
		assert.strictEqual(comps[2].targetProvider ?? '', '');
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
