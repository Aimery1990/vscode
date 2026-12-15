/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { activeToolGrants, aiAgentPermissionProblem, grantAiAgentPermissions, isLowRiskPermission, LOW_RISK_AI_AGENT_PERMISSIONS } from '../../common/aiAgentNeeds.js';
import { AI_AGENT_PERMISSION_IDS, DEFAULT_AI_AGENT_PERMISSIONS } from '../../common/aiAgentToolGroups.js';
import { pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { applyWorkflowEdits, checkWorkflowGraph } from '../../../workflowsManager/common/workflowAiCanvas.js';

/*
 * CI-169 (ANYAG-0751): the AI that builds a workflow ticks the low-risk permissions an AI Agent card's goal needs (and
 * "Whole workspace" in a node), records who and why on the card, never ticks high-risk ones on its own judgement, keeps
 * its own high-risk ticks only with the user's words (user_said).
 */
suite('CI-169 the workflow builder sets AI Agent permissions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const NOW = '2026-12-15T17:30:00.000Z';
	const grant = (card: Record<string, unknown>, userSaid?: string, before = DEFAULT_AI_AGENT_PERMISSIONS) => grantAiAgentPermissions(card, { inWorkflowNode: true, before: [...before], userSaid, now: NOW });

	test('low-risk and high-risk classes', () => {
		assert.deepStrictEqual([...LOW_RISK_AI_AGENT_PERMISSIONS], ['tickets.read', 'tickets.create', 'tickets.change', 'templates.read', 'templates.create', 'templates.change']);
		assert.deepStrictEqual(AI_AGENT_PERMISSION_IDS.filter(id => !isLowRiskPermission(id)), ['tickets.delete', 'tickets.run', 'templates.delete', 'workspaces.read', 'workspaces.add']);
	});

	test('auto-grant each low-risk permission the goal needs, with the reason; scope set in a node', () => {
		const cases: [string, string][] = [
			['Create a doc ticket of type spec for this project.', 'tickets.create'],
			['Update the ticket status to Done.', 'tickets.change'],
			['Create a new template for bug reports.', 'templates.create'],
			['Use anyagent_get_ticket_data to read DEMO-0001.', 'tickets.read']
		];
		for (const [goal, perm] of cases) {
			const card: Record<string, unknown> = { type: 'ai_agent', agentGoal: goal, ...(perm === 'tickets.read' ? { agentTools: ['templates.read'] } : {}) };
			const r = grant(card, undefined, perm === 'tickets.read' ? ['templates.read'] : DEFAULT_AI_AGENT_PERMISSIONS);
			assert.deepStrictEqual(r.granted.map(g => g.permission), [perm], goal);
			assert.match(r.granted[0].because, /^the goal says "/, goal);
			assert.ok((card.agentTools as string[]).includes(perm), goal);
			assert.deepStrictEqual(r.notGranted, [], goal);
			assert.deepStrictEqual(card.agentToolsGrantedBy, [{ permission: perm, by: 'AI (workflow builder)', because: r.granted[0].because, at: NOW }], goal);
			const scoped = perm.startsWith('tickets.') && perm !== 'tickets.read';
			assert.strictEqual(card.agentScope, scoped ? 'workspace' : undefined, goal);
			assert.strictEqual(r.scopeSet, scoped ? 'workspace' : undefined, goal);
			assert.strictEqual(aiAgentPermissionProblem(card, true), undefined, goal);
		}
		// Chinese goal, create + change
		const zh: Record<string, unknown> = { type: 'ai_agent', agentGoal: '创建一个工单，然后修改这个工单的状态' };
		assert.deepStrictEqual(grant(zh).granted.map(g => g.permission), ['tickets.create', 'tickets.change']);
		// a status change without the word "ticket" (CI-169), English and Chinese; "the status" read only is not one
		const ids = (goal: string) => grant({ type: 'ai_agent', agentGoal: goal }).granted.map(g => g.permission);
		assert.deepStrictEqual(ids('Create a ticket, then change its status to Done.'), ['tickets.create', 'tickets.change']);
		assert.deepStrictEqual(ids('\u7136\u540e\u628a\u5b83\u7684\u72b6\u6001\u6539\u4e3a\u5b8c\u6210'), ['tickets.change']);
		assert.deepStrictEqual(ids('Report the status of each ticket.'), []);
		assert.deepStrictEqual(ids('Do not change the status.'), []);
		// rules: "the rules say"
		const rules: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Summarize the project.', agentInstructions: 'Write a report ticket at the end.' };
		assert.match(grant(rules).granted[0].because, /^the rules say "/);
		// on a ticket card (not a node) the scope stays
		const onTicket: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Create a child ticket for each finding.' };
		grantAiAgentPermissions(onTicket, { inWorkflowNode: false, before: [...DEFAULT_AI_AGENT_PERMISSIONS] });
		assert.strictEqual(onTicket.agentScope, undefined);
	});

	test('high-risk needs are never auto-granted: not granted, the warning and its button stay', () => {
		for (const [goal, perm] of [['Delete the old tickets of this workspace.', 'tickets.delete'], ['Run the workflow DEMO-0005.', 'tickets.run'], ['Delete the unused templates.', 'templates.delete'], ['Use anyagent_list_workspaces to find the right workspace.', 'workspaces.read'], ['Call anyagent_create_workspace for the new client.', 'workspaces.add']] as const) {
			const card: Record<string, unknown> = { type: 'ai_agent', agentGoal: goal };
			const r = grant(card);
			assert.deepStrictEqual(r.granted, [], goal);
			assert.deepStrictEqual(r.notGranted.map(g => g.permission), [perm], goal);
			assert.match(r.notGranted[0].reason, /high-risk/, goal);
			assert.ok(!((card.agentTools as string[] | undefined) ?? []).includes(perm), goal);
			const p = aiAgentPermissionProblem(card, true, 'Agent', 'n1')!;
			assert.deepStrictEqual([...p.missing], [perm], goal);
			assert.ok(p.ui.fixButton, goal);
			assert.match(p.message, /high-risk: the AI never ticks it on its own/, goal);
		}
		// mixed: the low-risk part is ticked, the high-risk part is not
		const mixed: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Create a summary ticket and delete the old tickets.' };
		const r = grant(mixed);
		assert.deepStrictEqual(r.granted.map(g => g.permission), ['tickets.create']);
		assert.deepStrictEqual(r.notGranted.map(g => g.permission), ['tickets.delete']);
	});

	test('the calling AI: a needed low-risk one it left out is added; its own high-risk ticks need the user\'s words', () => {
		const leftOut: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Create a ticket and then change its status.', agentTools: ['tickets.read', 'tickets.create'] };
		assert.deepStrictEqual(grant(leftOut).granted.map(g => g.permission), ['tickets.create', 'tickets.change']);
		assert.deepStrictEqual(leftOut.agentTools, ['tickets.read', 'tickets.create', 'tickets.change']);
		// high-risk ticked without user_said: removed and reported
		const noWords: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Delete the old tickets.', agentTools: ['tickets.read', 'tickets.delete'] };
		const r1 = grant(noWords);
		assert.deepStrictEqual(noWords.agentTools, ['tickets.read']);
		assert.deepStrictEqual(r1.notGranted.map(g => g.permission), ['tickets.delete']);
		assert.strictEqual(noWords.agentToolsGrantedBy, undefined);
		// with the user's words: kept and recorded with them
		const words: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Delete the old tickets.', agentTools: ['tickets.read', 'tickets.delete'] };
		const r2 = grant(words, 'you may delete the old tickets');
		assert.deepStrictEqual(words.agentTools, ['tickets.read', 'tickets.delete']);
		assert.deepStrictEqual(r2.granted, [{ permission: 'tickets.delete', label: 'Delete tickets', because: 'you said "you may delete the old tickets"' }]);
		assert.strictEqual(words.agentScope, 'workspace');
		assert.deepStrictEqual(r2.notGranted, []);
		// a high-risk permission a person ticked before stays
		const person: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Run the workflow DEMO-0005.', agentTools: ['tickets.read', 'tickets.run'], agentScope: 'workspace' };
		const r3 = grant(person, undefined, ['tickets.read', 'tickets.run']);
		assert.deepStrictEqual(person.agentTools, ['tickets.read', 'tickets.run']);
		assert.deepStrictEqual(r3.granted, []);
		assert.deepStrictEqual(r3.notGranted, []);
		// low-risk ticked by the AI without a need in the text: recorded with the user's words, or "no reason"
		const extra: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Summarize the project.', agentTools: ['tickets.read', 'templates.read', 'templates.create'] };
		assert.match(grant(extra, '你可以按照需要去创建一些模板').granted[0].because, /^you said "/);
	});

	test('no grant when the text does not need it (negation, read only, prepositions); conditional still gets it', () => {
		for (const goal of ['Do not create tickets; only report.', '不要创建工单，只读取。', 'Summarize the open tickets.', 'Add a comment to the ticket.', 'Make sure the tickets have a status.']) {
			const card: Record<string, unknown> = { type: 'ai_agent', agentGoal: goal };
			const r = grant(card);
			assert.deepStrictEqual(r.granted, [], goal);
			assert.strictEqual(card.agentTools, undefined, goal);
			assert.strictEqual(card.agentScope, undefined, goal);
			assert.strictEqual(card.agentToolsGrantedBy, undefined, goal);
		}
		// a conditional sentence needs the permission (CI-167 warns for it): ticked, the reason quotes the condition
		const cond: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Check the ticket. If anything is missing, create a follow-up ticket.' };
		assert.deepStrictEqual(grant(cond).granted.map(g => g.permission), ['tickets.create']);
	});

	test('the grant record: kept in the card settings, only while ticked; untick clears it', () => {
		const card: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Create a ticket, then update the ticket status.' };
		grant(card);
		const cfg = pickAiAgentConfig(card);
		assert.deepStrictEqual(cfg.agentToolsGrantedBy!.map(g => g.permission), ['tickets.create', 'tickets.change']);
		// a person unticks "Create tickets": the record of it is no longer in force
		assert.deepStrictEqual(activeToolGrants(cfg.agentToolsGrantedBy, ['tickets.read', 'tickets.change', 'templates.read']).map(g => g.permission), ['tickets.change']);
		// the AI sets agentTools without it again (explicit): its record is removed from the card
		card.agentTools = ['tickets.read', 'templates.read'];
		card.agentGoal = 'Summarize the project.';
		grant(card, undefined, ['tickets.read', 'tickets.create', 'tickets.change', 'templates.read']);
		assert.strictEqual(card.agentToolsGrantedBy, undefined);
		// junk is dropped
		assert.deepStrictEqual(pickAiAgentConfig({ agentToolsGrantedBy: [{ permission: 'nope' }, 'x', { permission: 'tickets.create', because: 'b' }] }).agentToolsGrantedBy, [{ permission: 'tickets.create', by: 'AI', because: 'b', at: '' }]);
	});

	test('anyagent_edit_workflow: add_node / add_card / update_card tick, record and report; user_said', () => {
		let n = 0;
		const newId = (p: string) => `${p}_${++n}`;
		const base = { nodes: [{ id: 'start', type: 'circle', label: 'Start', x: 0, y: 0, width: 64, height: 64 }], links: [] };
		const r = applyWorkflowEdits(base, [
			{ op: 'add_node', id: 'make', title: 'Make doc', cards: [{ type: 'ai_agent', title: 'Make Doc', settings: { agentGoal: 'Create a doc ticket of type X for this project.' } }] },
			{ op: 'add_link', from: 'start', to: 'make' },
			{ op: 'add_node', id: 'clean', title: 'Clean up' },
			{ op: 'add_link', from: 'make', to: 'clean' },
			{ op: 'add_card', node: 'clean', type: 'ai_agent', title: 'Cleaner', settings: { agentGoal: 'Delete the old tickets.' } }
		], { newId });
		assert.ok(r.ok, r.error);
		const comp = (id: string) => (r.data!.nodes.find(x => x.id === id)!.pipeline as { component: Record<string, unknown> }[])[0].component;
		assert.deepStrictEqual(comp('make').agentTools, ['tickets.read', 'tickets.create', 'templates.read']);
		assert.strictEqual(comp('make').agentScope, 'workspace');
		assert.strictEqual((comp('make').agentToolsGrantedBy as { permission: string }[])[0].permission, 'tickets.create');
		assert.deepStrictEqual(r.granted!.map(g => [g.node, g.card, g.permission, g.agentScope]), [['make', 'Make Doc', 'tickets.create', 'workspace']]);
		assert.deepStrictEqual(r.notGranted!.map(g => [g.node, g.card, g.permission]), [['clean', 'Cleaner', 'tickets.delete']]);
		const warnings = checkWorkflowGraph(r.data).filter(w => w.problem === 'agent_missing_permission');
		assert.deepStrictEqual(warnings.map(w => w.node), ['clean']);
		// the user allowed it in the chat: update_card with user_said keeps it
		const r2 = applyWorkflowEdits(r.data, [{ op: 'update_card', node: 'clean', card: 'Cleaner', settings: { agentTools: ['tickets.read', 'templates.read', 'tickets.delete'] }, user_said: '可以删除旧工单' }], { newId });
		assert.ok(r2.ok, r2.error);
		assert.deepStrictEqual(r2.granted!.map(g => [g.permission, g.because]), [['tickets.delete', 'you said "可以删除旧工单"']]);
		assert.deepStrictEqual(checkWorkflowGraph(r2.data).filter(w => w.problem === 'agent_missing_permission'), []);
		// a title-only update does not touch permissions
		const r3 = applyWorkflowEdits(r2.data, [{ op: 'update_card', node: 'make', card: 'Make Doc', title: 'Make the doc' }], { newId });
		assert.strictEqual(r3.granted, undefined);
		// user_said on a card that is not an AI Agent is an error
		const r4 = applyWorkflowEdits(r2.data, [{ op: 'add_card', node: 'clean', type: 'python', title: 'Py', settings: { pythonCode: 'OUTPUT = 1' }, user_said: 'ok' }], { newId });
		assert.strictEqual(r4.ok, false);
		assert.match(r4.error!, /"user_said" is only for AI Agent cards/);
	});
});
