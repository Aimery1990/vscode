/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aiAgentPermissionProblem } from '../../common/aiAgentNeeds.js';

/*
 * UI-150 (ANYAG-0746): the permission warning on the AI Agent card is for people (title, what is wrong, numbered steps,
 * tip, fix button; no JSON, no tool names), while the AI keeps the full message with the exact JSON fix.
 */
// CI-171: the default now creates and runs tickets; the read-only cards below tick only the read permissions
suite('UI-150 AI Agent permission warning text', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const demoGoal = 'Create a formal v-model-requirement-spec ticket for this project. Fill all fields with comprehensive resume app requirements.';
	const demoRules = 'Use CREATE_TICKETS: create type \'v-model-requirement-spec\' under path \'.\'.';
	// CI-196: the needs come from the check by meaning (permissionHint.ts), with its reason and model
	const hint = { needs: [{ permission: 'tickets.create' as const, because: 'Create a formal v-model-requirement-spec ticket' }], reason: 'It must create the spec ticket itself.', model: 'fast-model' };
	const noJson = (s: string) => !/[{}\[\]]/.test(s) && !/agentTools|agentScope|update_card|anyagent_/.test(s);

	test('workflow node, read only, goal creates tickets: title, problem, two steps, tip, button', () => {
		const p = aiAgentPermissionProblem({ agentGoal: demoGoal, agentInstructions: demoRules, agentTools: ['tickets.read', 'templates.read'], agentScope: 'children' }, true, 'Create Spec', 'req', hint)!;
		const ui = p.ui;
		assert.strictEqual(ui.title, 'This agent may need a permission');
		assert.deepStrictEqual([...ui.problems], [
			'The goal may need the agent to create tickets ("Create a formal v-model-requirement-spec ticket"), but "Create tickets" is not ticked.',
			'Why (checked by fast-model): It must create the spec ticket itself.',
			'In a workflow step the agent has no ticket of its own, so it can change tickets only when "Tickets the agent may change" is "Whole workspace". Now it is "This ticket and its children".'
		]);
		assert.deepStrictEqual([...ui.steps], [
			'If the agent itself must do that, tick "Create tickets" under "Tools the agent may use". If the text only describes it, ignore this hint.',
			'Set "Tickets the agent may change" to "Whole workspace".'
		]);
		assert.match(ui.tip ?? '', /^Tip: to make a document ticket from a template, a Create Tickets card is simpler than an AI Agent\./);
		assert.strictEqual(ui.fixButton, 'Tick the missing permissions and set Whole workspace');
		for (const s of [ui.title, ...ui.problems, ...ui.steps, ui.tip ?? '', ui.fixButton ?? '']) {
			assert.ok(noJson(s), s);
			assert.doesNotMatch(s, /\p{Extended_Pictographic}/u);
		}
		// the AI message is unchanged: the exact update_card JSON fix and the Create Tickets card hint
		assert.match(p.message, /update_card \{"node":"req","card":"Create Spec","settings":\{"agentTools":\["tickets.read","tickets.create","templates.read"\],"agentScope":"workspace"\}\}/);
		assert.match(p.message, /Create Tickets card \(type create_tickets/);
	});

	test('ticket card (not a node): no scope step; several missing permissions', () => {
		const p = aiAgentPermissionProblem({ agentGoal: 'Summarize the open tickets.', agentInstructions: 'Then update the parent ticket and run the workflow DEMO-0005.', agentTools: ['tickets.read', 'templates.read'] }, false, 'AI Agent', undefined, { needs: [{ permission: 'tickets.change', because: 'update the parent ticket' }, { permission: 'tickets.run', because: 'run the workflow DEMO-0005' }] })!;
		assert.strictEqual(p.ui.title, 'This agent may need more permissions');
		assert.deepStrictEqual([...p.ui.problems], ['The goal may need the agent to change tickets and run tickets or workflows ("update the parent ticket"), but "Change tickets" and "Run tickets and workflows" are not ticked.']);
		assert.deepStrictEqual([...p.ui.steps], ['If the agent itself must do that, tick "Change tickets" and "Run tickets and workflows" under "Tools the agent may use". If the text only describes it, ignore this hint.']);
		assert.strictEqual(p.ui.tip, undefined);
		assert.strictEqual(p.ui.fixButton, 'Tick the missing permissions');
		assert.match(p.message, /Fix: tick .*\(settings \{"agentTools"/);
	});

	test('only the scope is wrong: its own title and button', () => {
		const p = aiAgentPermissionProblem({ agentGoal: 'Create a ticket for each finding.', agentTools: ['tickets.read', 'tickets.create'], agentScope: 'ticket' }, true)!;
		assert.strictEqual(p.ui.title, 'This agent cannot change tickets here');
		assert.deepStrictEqual([...p.ui.steps], ['Set "Tickets the agent may change" to "Whole workspace".']);
		assert.strictEqual(p.ui.fixButton, 'Set Whole workspace');
		assert.match(p.ui.problems[0], /Now it is "This ticket"\.$/);
	});

	test('a card name without a permission: plain words, no one-click fix', () => {
		const p = aiAgentPermissionProblem({ agentGoal: 'Collect the data, then use http_request to post it.' }, false)!;
		assert.strictEqual(p.ui.title, 'The goal names a card as if it were a tool');
		assert.deepStrictEqual([...p.ui.problems], ['The text names http_request, which is the HTTP Request card, not something the agent can use.']);
		assert.match(p.ui.steps[0], /^Change the text that names http_request: an agent cannot call web addresses/);
		assert.strictEqual(p.ui.fixButton, undefined);
	});

	test('after the fix there is no warning', () => {
		const p = aiAgentPermissionProblem({ agentGoal: demoGoal, agentInstructions: demoRules, agentTools: ['tickets.read', 'templates.read'], agentScope: 'children' }, true, 'AI Agent', undefined, hint)!;
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: demoGoal, agentInstructions: demoRules, ...p.fixSettings }, true, 'AI Agent', undefined, hint), undefined);
		// CI-171: a new card (no agentTools, no scope) in a node may create tickets on the whole workspace: no warning
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: demoGoal, agentInstructions: demoRules }, true), undefined);
	});
});
