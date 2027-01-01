/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { activeToolGrants, aiAgentPermissionProblem, ASK_USER_FIRST_PERMISSIONS, grantAiAgentPermissions, isLowRiskPermission, LOW_RISK_AI_AGENT_PERMISSIONS } from '../../common/aiAgentNeeds.js';
import { AI_AGENT_PERMISSION_IDS, DEFAULT_AI_AGENT_PERMISSIONS } from '../../common/aiAgentToolGroups.js';
import { effectiveAiAgentConfig, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { applyWorkflowEdits, checkWorkflowGraph } from '../../../workflowsManager/common/workflowAiCanvas.js';

/*
 * CI-169 (ANYAG-0751) / CI-171 (ANYAG-0753): the AI that builds a workflow ticks the low-risk permissions an AI Agent
 * card's goal needs, records who and why on the card, keeps high-risk ticks only with the user's words (user_said) and
 * stops to ask for other workspaces. A new card may read, create and run tickets and read templates. CI-170 (ANYAG-0752):
 * the limits the builder sets are recorded with its reason.
 */
suite('CI-169 / CI-170 / CI-171 the workflow builder sets AI Agent permissions and limits', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const NOW = '2026-12-15T17:30:00.000Z';
	const grant = (card: Record<string, unknown>, userSaid?: string, before: readonly string[] = DEFAULT_AI_AGENT_PERMISSIONS) => grantAiAgentPermissions(card, { inWorkflowNode: true, before: [...before] as never, userSaid, now: NOW });

	test('CI-171 defaults and the risk classes', () => {
		assert.deepStrictEqual([...DEFAULT_AI_AGENT_PERMISSIONS], ['tickets.read', 'tickets.create', 'tickets.run', 'templates.read', 'files.read', 'memory.read']); // CI-197
		// a card that stores no agentTools gets the new default
		assert.deepStrictEqual([...effectiveAiAgentConfig({}, {}).agentTools], ['tickets.read', 'tickets.create', 'tickets.run', 'templates.read', 'files.read', 'memory.read']);
		assert.deepStrictEqual([...LOW_RISK_AI_AGENT_PERMISSIONS], ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.run', 'templates.read', 'templates.create', 'templates.change', 'memory.read', 'files.read']);
		// CI-188: files and commands are high-risk too (the AI ticks them only with the user's words)
		assert.deepStrictEqual(AI_AGENT_PERMISSION_IDS.filter(id => !isLowRiskPermission(id)), ['tickets.delete', 'templates.delete', 'workspaces.read', 'workspaces.add', 'files.create', 'files.change', 'files.delete', 'commands.run', 'memory.change', 'components.run', 'ssh.run', 'web.request', 'mcp.use', 'web.use']);
		assert.deepStrictEqual([...ASK_USER_FIRST_PERMISSIONS], ['workspaces.read', 'workspaces.add']);
		// in a node a card without scope already works on the whole workspace: a new card that creates tickets has no warning
		assert.strictEqual(aiAgentPermissionProblem({ agentGoal: 'Create a doc ticket and run it.' }, true, 'AI Agent', undefined, { needs: [{ permission: 'tickets.create', because: 'Create a doc ticket' }] }), undefined);
	});

	test('CI-196: no permission is ticked from goal words; the AI\'s own low-risk ticks stay and are recorded', () => {
		for (const goal of ['Update the ticket status to Done.', 'Create a new template for bug reports.', 'Delete the old tickets of this workspace.', 'Use anyagent_list_workspaces to find the right workspace.']) {
			const card: Record<string, unknown> = { type: 'ai_agent', agentGoal: goal };
			const r = grant(card);
			assert.deepStrictEqual([r.granted, r.notGranted], [[], []], goal);
			assert.strictEqual(card.agentTools, undefined, goal);
			assert.strictEqual(card.agentToolsGrantedBy, undefined, goal);
		}
		// the AI that builds the workflow judged the goal and ticked "Change tickets": kept and recorded
		const ticked: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Update the ticket status to Done.', agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'tickets.change'], agentScope: 'children' };
		const r = grant(ticked);
		assert.deepStrictEqual(r.granted.map(g => [g.permission, g.because]), [['tickets.change', 'the AI that built this workflow ticked it (it gave no reason)']]);
		assert.strictEqual(r.scopeSet, 'workspace');
		// high-risk ticked by the AI without the user's words: unticked again, the AI is told to ask
		const del: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Delete the old tickets.', agentTools: ['tickets.read', 'tickets.delete'] };
		assert.deepStrictEqual(grant(del).notGranted.map(g => g.permission), ['tickets.delete']);
		const ws: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Find the client.', agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'workspaces.read'] };
		const w = grant(ws).notGranted[0];
		assert.deepStrictEqual([w.permission, w.askUserNow], ['workspaces.read', true]);
		assert.match(w.reason, /STOP and ask the user in the chat/);
	});

	test('the user\'s words grant change / delete / other workspaces; the AI\'s own high-risk ticks need them', () => {
		const noWords: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Delete the old tickets.', agentTools: ['tickets.read', 'tickets.delete'] };
		const r1 = grant(noWords);
		assert.deepStrictEqual(noWords.agentTools, ['tickets.read']);
		assert.deepStrictEqual(r1.notGranted.map(g => g.permission), ['tickets.delete']);
		assert.strictEqual(noWords.agentToolsGrantedBy, undefined);
		const words: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Delete the old tickets.', agentTools: ['tickets.read', 'tickets.delete'] };
		const r2 = grant(words, '请允许它 Delete tickets。');
		assert.deepStrictEqual(words.agentTools, ['tickets.read', 'tickets.delete']);
		assert.deepStrictEqual(r2.granted, [{ permission: 'tickets.delete', label: 'Delete tickets', because: 'you said "请允许它 Delete tickets。"' }]);
		assert.deepStrictEqual(r2.notGranted, []);
		const ws: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Use anyagent_list_workspaces to find the client.', agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'workspaces.read'] };
		assert.deepStrictEqual(grant(ws, 'yes, it may use other workspaces').granted.map(g => g.permission), ['workspaces.read']);
		// a high-risk permission a person ticked before stays
		const person: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Delete the old tickets.', agentTools: ['tickets.read', 'tickets.delete'], agentScope: 'workspace' };
		const r3 = grant(person, undefined, ['tickets.read', 'tickets.delete']);
		assert.deepStrictEqual(person.agentTools, ['tickets.read', 'tickets.delete']);
		assert.deepStrictEqual([r3.granted, r3.notGranted], [[], []]);
		// low-risk ticked by the AI with the user's words (no need in the text): recorded with them
		const extra: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Summarize the project.', agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'templates.create'] };
		assert.match(grant(extra, '你可以按照需要去创建一些模板').granted[0].because, /^you said "/);
	});

	test('the grant record: kept in the card settings, only while ticked; untick clears it', () => {
		const card: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'Update the ticket, then create a new template for it.', agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'tickets.change', 'templates.create'] };
		grant(card);
		const cfg = pickAiAgentConfig(card);
		assert.deepStrictEqual(cfg.agentToolsGrantedBy!.map(g => g.permission), ['tickets.change', 'templates.create']);
		assert.deepStrictEqual(activeToolGrants(cfg.agentToolsGrantedBy, ['tickets.read', 'tickets.change', 'templates.read']).map(g => g.permission), ['tickets.change']);
		card.agentTools = [...DEFAULT_AI_AGENT_PERMISSIONS];
		card.agentGoal = 'Summarize the project.';
		grant(card, undefined, [...DEFAULT_AI_AGENT_PERMISSIONS, 'tickets.change', 'templates.create']);
		assert.strictEqual(card.agentToolsGrantedBy, undefined);
		assert.deepStrictEqual(pickAiAgentConfig({ agentToolsGrantedBy: [{ permission: 'nope' }, 'x', { permission: 'tickets.change', because: 'b' }] }).agentToolsGrantedBy, [{ permission: 'tickets.change', by: 'AI', because: 'b', at: '' }]);
	});

	test('anyagent_edit_workflow: new cards get the defaults; grants, user_said, stop-and-ask and limits are reported', () => {
		let n = 0;
		const newId = (p: string) => `${p}_${++n}`;
		const base = { nodes: [{ id: 'start', type: 'circle', label: 'Start', x: 0, y: 0, width: 64, height: 64 }], links: [] };
		const r = applyWorkflowEdits(base, [
			{ op: 'add_node', id: 'make', title: 'Make doc', cards: [{ type: 'ai_agent', title: 'Make Doc', settings: { agentGoal: 'Create a doc ticket of type X, then change its status to Done.', agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'tickets.change'], agentTimeLimitSec: 3600 }, limits_reason: 'the goal creates and changes 8 tickets', user_said: 'an hour at most: 3600 seconds' }] },
			{ op: 'add_link', from: 'start', to: 'make' },
			{ op: 'add_node', id: 'clean', title: 'Clean up' },
			{ op: 'add_link', from: 'make', to: 'clean' },
			{ op: 'add_card', node: 'clean', type: 'ai_agent', title: 'Cleaner', settings: { agentGoal: 'Delete the old tickets.', agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'tickets.delete'] } },
			{ op: 'add_card', node: 'clean', type: 'ai_agent', title: 'Looker', settings: { agentGoal: 'Use anyagent_list_workspaces to find the client workspace.', agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'workspaces.read'] } },
			{ op: 'add_card', node: 'clean', type: 'ai_agent', title: 'Plain', settings: { agentGoal: 'Create a summary ticket.' } }
		], { newId });
		assert.ok(r.ok, r.error);
		const comp = (id: string, k = 0) => (r.data!.nodes.find(x => x.id === id)!.pipeline as { component: Record<string, unknown> }[])[k].component;
		assert.deepStrictEqual(comp('make').agentTools, ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.run', 'templates.read', 'files.read', 'memory.read']);
		assert.strictEqual(comp('make').agentScope, undefined);
		assert.deepStrictEqual(r.granted!.map(g => [g.node, g.card, g.permission]), [['make', 'Make Doc', 'tickets.change']]);
		assert.deepStrictEqual(r.notGranted!.map(g => [g.card, g.permission, !!g.askUserNow]), [['Cleaner', 'tickets.delete', false], ['Looker', 'workspaces.read', true]]);
		// a new card keeps no agentTools: the 4 defaults apply
		assert.strictEqual(comp('clean', 2).agentTools, undefined);
		assert.deepStrictEqual([...effectiveAiAgentConfig(pickAiAgentConfig(comp('clean', 2)), {}).agentTools], [...DEFAULT_AI_AGENT_PERMISSIONS]);
		// limits recorded with the reason
		assert.deepStrictEqual(r.limitsSet, [{ node: 'make', card: 'Make Doc', values: { agentTimeLimitSec: 3600 }, because: 'the goal creates and changes 8 tickets' }]);
		assert.deepStrictEqual((comp('make').limitsSetBy as { values: unknown }).values, { agentTimeLimitSec: 3600 });
		assert.strictEqual(pickAiAgentConfig(comp('make')).limitsSetBy!.because, 'the goal creates and changes 8 tickets');
		// CI-196: no warning guessed from the goal words
		assert.deepStrictEqual(checkWorkflowGraph(r.data).filter(w => w.problem === 'agent_missing_permission'), []);
		// the user allowed deleting in the chat: update_card with user_said keeps it
		const r2 = applyWorkflowEdits(r.data, [{ op: 'update_card', node: 'clean', card: 'Cleaner', settings: { agentTools: [...DEFAULT_AI_AGENT_PERMISSIONS, 'tickets.delete'] }, user_said: '请允许它 Delete tickets。' }], { newId });
		assert.ok(r2.ok, r2.error);
		assert.deepStrictEqual(r2.granted!.map(g => [g.permission, g.because]), [['tickets.delete', 'you said "请允许它 Delete tickets。"']]);
		// a title-only update does not touch permissions; limits_reason without limits and user_said on another card type are errors
		assert.strictEqual(applyWorkflowEdits(r2.data, [{ op: 'update_card', node: 'make', card: 'Make Doc', title: 'Make the doc' }], { newId }).granted, undefined);
		assert.match(applyWorkflowEdits(r2.data, [{ op: 'update_card', node: 'make', card: 'Make Doc', title: 'X', limits_reason: 'why' }], { newId }).error!, /"limits_reason" goes with the limit settings/);
		assert.match(applyWorkflowEdits(r2.data, [{ op: 'add_card', node: 'clean', type: 'python', title: 'Py', settings: { pythonCode: 'OUTPUT = 1' }, user_said: 'ok' }], { newId }).error!, /"user_said" is only for AI Agent cards/);
		// a shell card's timeout with a reason is recorded too
		const r5 = applyWorkflowEdits(r2.data, [{ op: 'add_card', node: 'clean', type: 'shell', title: 'Sh', settings: { shellScript: 'ls', shellTimeoutSec: 900 }, limits_reason: 'the build takes about 10 minutes' }], { newId });
		assert.ok(r5.ok, r5.error);
		assert.deepStrictEqual(r5.limitsSet!.map(l => l.values), [{ shellTimeoutSec: 900 }]);
		// the AI cannot write the records itself through settings
		assert.strictEqual(applyWorkflowEdits(r2.data, [{ op: 'update_card', node: 'make', card: 'Make Doc', settings: { agentToolsGrantedBy: [] } }], { newId }).ok, false);
	});
});
