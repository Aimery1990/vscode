/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aiAgentCardNameUses, aiAgentPermissionProblem, IAiAgentNeedsHint } from '../../common/aiAgentNeeds.js';
import { checkAiAgentToolCall, comparablePath, IAiAgentGuardContext, otherWorkspaceProblem, withOwnWorkspace } from '../../common/aiAgentGuard.js';
import { summarizePermissions } from '../../common/aiAgentToolGroups.js';
import { checkWorkflowGraph, isFailLinkLabel } from '../../../workflowsManager/common/workflowAiCanvas.js';
import { canIgnoreError, classifyStepFailure, stepFailureOutcome } from '../../../customModules/common/ignoreError.js';

/*
 * CI-167 (ANYAG-0744): what an AI Agent card's goal / rules need compared with its permissions (warning with the exact
 * fix) and the card staying in its own workspace. CI-195: the words no longer fail a run.
 */
suite('CI-167 AI Agent needs, goal check, own workspace', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// the real DEMOW-0049 card (text only)
	const demoGoal = 'Create a formal v-model-requirement-spec ticket for this project. Fill all fields with comprehensive resume app requirements, acceptance criteria, and non-functional requirements.';
	const demoRules = 'Use CREATE_TICKETS: create type \'v-model-requirement-spec\' under path \'.\', title \'My Resume Web App - Requirements Specification\'.';

	test('CI-196: no permission is guessed from goal words (the word lists were removed)', async () => {
		const mod = await import('../../common/aiAgentNeeds.js') as Record<string, unknown>;
		assert.strictEqual(mod.aiAgentNeededPermissions, undefined);
		// without a hint judged by meaning, a goal's words alone give no warning
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: demoGoal, agentInstructions: demoRules, agentTools: ['tickets.read', 'templates.read'] }, false), undefined);
	});

	test('card names used as tools are reported with what to use instead', () => {
		const uses = aiAgentCardNameUses('Use RUN_TICKETS on the new ticket, then http_request to post it.');
		assert.deepStrictEqual(uses.map(u => u.name), ['RUN_TICKETS', 'http_request']);
		assert.match(uses[0].instead, /anyagent_run_ticket/);
		assert.deepStrictEqual(aiAgentCardNameUses('Summarize the tickets.'), []);
	});

	// CI-196: what the goal needs comes from the check by meaning
	const hint: IAiAgentNeedsHint = { needs: [{ permission: 'tickets.create', because: 'Create a formal v-model-requirement-spec ticket' }], reason: 'The agent itself must create the ticket.', model: 'fast-model' };

	test('problem: the DEMOW card (read only) gets the missing permission, the scope and the exact fix', () => {
		const p = aiAgentPermissionProblem({ agentGoal: demoGoal, agentInstructions: demoRules, agentTools: ['tickets.read', 'templates.read'], agentScope: 'children' }, true, 'Create Requirements Specification Ticket', 'requirements', hint)!;
		assert.deepStrictEqual([...p.missing], ['tickets.create']);
		assert.strictEqual(p.scopeFix, 'workspace');
		assert.deepStrictEqual(p.fixSettings, { agentTools: ['tickets.read', 'tickets.create', 'templates.read'], agentScope: 'workspace' });
		assert.match(p.message, /may need "Create tickets"/);
		// CI-195: a guess from the words never says the card fails
		assert.doesNotMatch(p.message, /fails/);
		assert.match(p.message, /update_card \{"node":"requirements","card":"Create Requirements Specification Ticket","settings":\{"agentTools":\["tickets.read","tickets.create","templates.read"\],"agentScope":"workspace"\}\}/);
		assert.match(p.message, /Create Tickets card \(type create_tickets/);
		assert.doesNotMatch(p.message, /[\u{1F300}-\u{1FAFF}]/u);
		// fixed: no problem
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: demoGoal, agentInstructions: demoRules, agentTools: ['tickets.read', 'templates.read', 'tickets.create'], agentScope: 'workspace' }, true, 'AI Agent', undefined, hint), undefined);
		assert.ok(p.ui.problems.some(l => l === 'Why (checked by fast-model): The agent itself must create the ticket.'), 'the model\'s reason is shown');
		// a ticket card (not a workflow node) keeps its own scope
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: 'Create a child ticket for each finding.', agentTools: ['tickets.read', 'tickets.create'] }, false), undefined);
		// read-only goal: nothing to say
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: 'Summarize the open tickets.' }, true), undefined);
		// card form wording (no node): tick the permissions
		assert.match(aiAgentPermissionProblem({ agentGoal: demoGoal, agentTools: ['tickets.read', 'templates.read'], agentScope: 'children' }, true, 'AI Agent', undefined, hint)!.message, /Fix: tick "Read tickets", "Create tickets", "Read templates" under "Tools the agent may use" and set "Tickets the agent may change" to "Whole workspace"/);
	});

	test('anyagent_edit_workflow / get_workflow warnings: agent_missing_permission (structural: scope) with node, card and fix', () => {
		const canvas = {
			nodes: [
				{ id: 'start', type: 'circle', label: 'Start' },
				{ id: 'req', type: 'round-rect', label: 'Requirements', pipeline: [{ id: 's1', type: 'component', component: { id: 'c1', type: 'ai_agent', label: 'Create Spec', agentGoal: demoGoal, agentInstructions: demoRules, agentTools: ['tickets.read', 'tickets.create', 'templates.read'], agentScope: 'children', outputVariableName: 'spec' } }] },
				{ id: 'end', type: 'circle', label: 'End' }
			],
			links: [{ id: 'l1', from: 'start', to: 'req' }, { id: 'l2', from: 'req', to: 'end' }]
		};
		const w = checkWorkflowGraph(canvas).filter(x => x.problem === 'agent_missing_permission');
		assert.strictEqual(w.length, 1);
		assert.strictEqual(w[0].node, 'req');
		assert.strictEqual(w[0].card, 'c1');
		assert.deepStrictEqual(w[0].fix, { agentTools: ['tickets.read', 'tickets.create', 'templates.read'], agentScope: 'workspace' });
		assert.match(w[0].message, /^Node 'Requirements' \(req\)|^Node .*Requirements/);
		const comp = canvas.nodes[1].pipeline![0].component as Record<string, unknown>;
		comp.agentTools = ['tickets.read', 'templates.read', 'tickets.create'];
		comp.agentScope = 'workspace';
		assert.deepStrictEqual(checkWorkflowGraph(canvas).filter(x => x.problem === 'agent_missing_permission'), []);
	});

	test('CI-195: no goal check from the words after a run (goalChangeNotDone removed)', async () => {
		const mod = await import('../../common/aiAgentNeeds.js') as Record<string, unknown>;
		assert.strictEqual(mod.goalChangeNotDone, undefined);
	});

	const ctx = (over: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		permissions: ['tickets.read', 'templates.read'], scope: 'workspace', cardLabel: 'AI Agent', workspaceFolder: '/spaces/DEMOW', workspaceCode: 'DEMOW', chainTicketIds: [],
		resolveTicketFolder: async () => undefined,
		...over
	});

	test('own workspace: other workspaces are refused (reading too) unless "Use other workspaces" is ticked', async () => {
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_query_workspace_tree', { workspace_id: 'AIMER' }))!, /works only in its own workspace \(DEMOW\).*Use other workspaces/);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_get_ticket_data', { ticket_id: 'ANYAG-0012' }))!, /the ticket 'ANYAG-0012'/);
		assert.match((await checkAiAgentToolCall(ctx(), 'GET_TICKETS', { workspace_uri: '/spaces/DEMOW', path: '/spaces/AIMER' }))!, /the folder '\/spaces\/AIMER'/);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_list_custom_modules', { workspace_id: '/spaces/AIMER' }))!, /another workspace/);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_list_workspaces', {}))!, /"Use other workspaces" is not ticked/);
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'anyagent_get_ticket_data', { ticket_id: 'DEMOW-0049' }), undefined);
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'anyagent_query_workspace_tree', { workspace_id: 'DEMOW' }), undefined);
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'GET_TICKETS', { workspace_uri: 'file:///spaces/DEMOW', path: '/spaces/DEMOW/DEMOW-0049' }), undefined);
		const wide = ctx({ permissions: ['tickets.read', 'templates.read', 'workspaces.read'] });
		assert.strictEqual(await checkAiAgentToolCall(wide, 'anyagent_query_workspace_tree', { workspace_id: 'AIMER' }), undefined);
		assert.strictEqual(await checkAiAgentToolCall(wide, 'anyagent_list_workspaces', {}), undefined);
		// changes stay in the own workspace even with "Use other workspaces"
		assert.match((await checkAiAgentToolCall(ctx({ permissions: ['tickets.read', 'tickets.change', 'workspaces.read'] }), 'anyagent_update_ticket', { workspace_id: 'AIMER', ticket_id: 'AIMER-0001', updates: {} }))!, /only change tickets of its own workspace/);
		// unknown own workspace: nothing limited here
		assert.strictEqual(otherWorkspaceProblem(ctx({ workspaceCode: undefined, workspaceFolder: undefined }), 'anyagent_get_ticket_data', { ticket_id: 'ANYAG-0012' }), undefined);
		assert.strictEqual(summarizePermissions(['tickets.read', 'workspaces.read']), 'Tickets: read \u00b7 Use other workspaces');
	});

	test('CI-180 own workspace on Windows: file URIs, backslashes and letter case', async () => {
		assert.strictEqual(comparablePath('file:///c%3A/Spaces/DEMOW/'), 'c:/spaces/demow');
		assert.strictEqual(comparablePath('/C:/Spaces/DEMOW'), 'c:/spaces/demow');
		assert.strictEqual(comparablePath('C:\\Spaces\\DEMOW\\'), 'c:/spaces/demow');
		assert.strictEqual(comparablePath('/spaces/DEMOW/'), '/spaces/DEMOW');
		const win = ctx({ workspaceFolder: 'c:\\Spaces\\DEMOW' });
		assert.strictEqual(await checkAiAgentToolCall(win, 'GET_TICKETS', { workspace_uri: 'file:///c%3A/Spaces/DEMOW', path: 'C:\\Spaces\\DEMOW\\DEMOW-0049' }), undefined);
		assert.strictEqual(await checkAiAgentToolCall(win, 'anyagent_list_custom_modules', { workspace_id: 'C:\\spaces\\demow' }), undefined);
		assert.match((await checkAiAgentToolCall(win, 'GET_TICKETS', { workspace_uri: 'file:///c%3A/Spaces/DEMOW', path: 'C:\\Spaces\\AIMER' }))!, /the folder 'C:\\Spaces\\AIMER'/);
		assert.match((await checkAiAgentToolCall(win, 'anyagent_list_custom_modules', { workspace_id: 'file:///d%3A/Other' }))!, /another workspace/);
	});

	test('own workspace filled in when the model leaves it out', () => {
		const c = ctx();
		assert.deepStrictEqual(withOwnWorkspace(c, 'anyagent_query_workspace_tree', {}, ['workspace_id', 'query']), { workspace_id: 'DEMOW' });
		assert.deepStrictEqual(withOwnWorkspace(c, 'GET_TICKETS', { title: 'x' }, ['workspace_uri', 'title', 'path']), { title: 'x', workspace_uri: '/spaces/DEMOW', path: '/spaces/DEMOW' });
		assert.deepStrictEqual(withOwnWorkspace(c, 'anyagent_get_ticket_data', { workspace_id: 'DEMOW', ticket_id: 'DEMOW-1' }, ['workspace_id', 'ticket_id']), { workspace_id: 'DEMOW', ticket_id: 'DEMOW-1' });
		assert.deepStrictEqual(withOwnWorkspace(ctx({ permissions: ['tickets.read', 'workspaces.read'] }), 'anyagent_query_workspace_tree', {}, ['workspace_id']), {});
	});

	test('a goal not reached is an error result: "Ignore error" may ignore it; a provider error may not; "fail" links', () => {
		assert.ok(canIgnoreError('ai_agent'));
		assert.strictEqual(classifyStepFailure('ai_agent', { goalNotReached: true }), 'errorResult');
		assert.strictEqual(classifyStepFailure('ai_agent', { stopReason: 'error' }), 'exception');
		const on = stepFailureOutcome({ type: 'ai_agent', ignoreError: true }, 'The AI Agent did not reach its goal.', undefined, 'errorResult');
		assert.ok(on.continueRun && on.failureIgnored);
		const off = stepFailureOutcome({ type: 'ai_agent' }, 'The AI Agent did not reach its goal.', undefined, 'errorResult');
		assert.ok(!off.continueRun && off.status === 'failed');
		assert.ok(isFailLinkLabel('fail') && isFailLinkLabel(' FAIL ') && !isFailLinkLabel('no') && !isFailLinkLabel('failed') && !isFailLinkLabel(undefined));
	});
});
