/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_CENTRAL_TOOL_IDS } from '../../../centeredChat/common/agentCentralTools.js';
import { anthropicThinkingKind, effortParamsFor, geminiThinkingKind, isEffortKnownUnsupported, isEffortRejection } from '../../common/agentEffort.js';
import { aiAgentConfigProblems, effectiveAiAgentConfig, parseJsonAnswer, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { aiAgentStartProblem, checkAiAgentToolCall, IAiAgentGuardContext } from '../../common/aiAgentGuard.js';
import { AI_AGENT_TOOL_GROUPS, allowedToolIds, toolGroupOf, toolGroupsChangeThings } from '../../common/aiAgentToolGroups.js';
import { checkRunnableCardValue, runnableCardValuesToolText } from '../../../customModules/common/ticketCardValues.js';
import { getComponentSpec } from '../../../customModules/common/componentRegistry.js';
import { callChainAiAgentKeys, callChainTicketIds, checkSubWorkflowCall } from '../../../workflowsManager/common/subWorkflowCallGraph.js';

/*
 * CI-140: the pure rules of the AI Agent card: tool groups (every Agent Central tool in exactly one), the run-time
 * allow-list and change scope, the recursion / nesting / already-running guards, settings and defaults, the reasoning
 * strength mapping.
 */
suite('CI-140 AI Agent rules', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tool groups: every Agent Central tool is in exactly one group; read is the only default', () => {
		for (const id of AGENT_CENTRAL_TOOL_IDS) {
			const groups = AI_AGENT_TOOL_GROUPS.filter(g => g.tools.includes(id));
			assert.strictEqual(groups.length, 1, `${id} is in ${groups.length} groups`);
		}
		const all = AI_AGENT_TOOL_GROUPS.flatMap(g => g.tools);
		assert.strictEqual(new Set(all).size, all.length);
		assert.deepStrictEqual(all.filter(id => !AGENT_CENTRAL_TOOL_IDS.includes(id)), []);
		// CI-141: all six groups are available; scoped = the change scope limits them
		assert.deepStrictEqual(AI_AGENT_TOOL_GROUPS.filter(g => g.available).map(g => g.id), ['read', 'edit_tickets', 'delete_tickets', 'edit_templates', 'run', 'workspaces']);
		assert.deepStrictEqual(AI_AGENT_TOOL_GROUPS.filter(g => g.scoped).map(g => g.id), ['edit_tickets', 'delete_tickets', 'run']);
		assert.strictEqual(toolGroupOf('anyagent_delete_ticket')?.id, 'delete_tickets');
		assert.ok(!toolGroupsChangeThings(['read']) && toolGroupsChangeThings(['read', 'edit_tickets']));
		const allowed = allowedToolIds(['read', 'delete_tickets']);
		assert.ok(allowed.has('anyagent_get_ticket_data') && allowed.has('anyagent_delete_ticket') && !allowed.has('anyagent_update_ticket') && !allowed.has('anyagent_run_ticket'));
	});

	const WS = '/ws';
	const folders: Record<string, string> = { 'ANYAG-0001': `${WS}/ANYAG-0001`, 'ANYAG-0002': `${WS}/ANYAG-0001/ANYAG-0002`, 'ANYAG-0009': `${WS}/ANYAG-0009` };
	const ctx = (over: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		groups: ['read', 'edit_tickets'], scope: 'children', cardLabel: 'AI Agent', ticketId: 'ANYAG-0001', ticketFolder: `${WS}/ANYAG-0001`,
		workspaceFolder: WS, workspaceCode: 'ANYAG', chainTicketIds: [],
		resolveTicketFolder: async ref => folders[ref.split('/').filter(Boolean).pop() ?? ''],
		...over
	});

	test('allow-list at run time: a tool of a group that is not ticked (or not available) is refused', async () => {
		assert.strictEqual(await checkAiAgentToolCall(ctx({ groups: ['read'] }), 'anyagent_get_ticket_data', { ticket_id: 'ANYAG-0009' }), undefined);
		assert.match((await checkAiAgentToolCall(ctx({ groups: ['read'] }), 'anyagent_update_ticket', { ticket_id: 'ANYAG-0001' }))!, /not allowed .*"Create and change tickets" is not ticked/);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_delete_ticket', { ticket_id: 'ANYAG-0002' }))!, /"Delete tickets" is not ticked/);
		assert.match((await checkAiAgentToolCall(ctx(), 'vscode_editFile', {}))!, /in no tool group/);
	});

	test('change scope: this ticket / this ticket and its children / whole workspace; always this workspace', async () => {
		const upd = (id: string) => ({ ticket_id: id, updates: { '/Status': 'Done' } });
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'anyagent_update_ticket', upd('ANYAG-0002')), undefined);
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'anyagent_update_ticket', upd('ANYAG-0001')), undefined);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_update_ticket', upd('ANYAG-0009')))!, /outside this AI Agent's change scope \(this ticket and its children\)/);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'ticket' }), 'anyagent_update_ticket', upd('ANYAG-0002')))!, /this ticket only/);
		assert.strictEqual(await checkAiAgentToolCall(ctx({ scope: 'ticket' }), 'anyagent_update_ticket', upd('ANYAG-0001')), undefined);
		assert.strictEqual(await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_update_ticket', upd('ANYAG-0009')), undefined);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_update_ticket', { ...upd('OTHER-0001'), workspace_id: 'OTHER' }))!, /only change tickets of its own workspace/);
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'anyagent_create_ticket', { parent_ticket: 'ANYAG-0001', title: 'x' }), undefined);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_create_ticket', { parent_ticket: '/', title: 'x' }))!, /workspace root/);
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'ticket' }), 'anyagent_create_ticket', { parent_ticket: 'ANYAG-0001', title: 'x' }))!, /creating a new ticket/);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_manage_links', { source_ticket_ids: ['ANYAG-0002'], target_ticket_ids: ['ANYAG-0009'], action: 'add' }))!, /changing ANYAG-0009/);
		assert.match((await checkAiAgentToolCall(ctx({ ticketFolder: undefined, ticketId: undefined }), 'anyagent_update_ticket', upd('ANYAG-0002')))!, /workflow node/);
	});

	test('never: changing its own card, or running its own ticket or a ticket on the call chain', async () => {
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_update_ticket', { ticket_id: 'ANYAG-0001', updates: { '/Custom/AI Agent': '{}' } }))!, /cannot change its own card/);
		assert.match((await checkAiAgentToolCall(ctx({ groups: ['read', 'edit_tickets', 'run'] }), 'anyagent_run_ticket', { ticket_id: '/ANYAG-0001' }))!, /cannot run the ticket it runs in.*Call chain: ANYAG-0001 -> ANYAG-0001/);
		assert.match((await checkAiAgentToolCall(ctx({ chainTicketIds: ['ANYAG-0009'] }), 'anyagent_run_ticket', { ticket_id: 'ANYAG-0009' }))!, /Call chain: ANYAG-0009 -> ANYAG-0001 -> ANYAG-0009/);
	});

	test('start guards: the same card already running; more than 2 AI Agents inside each other', () => {
		assert.match(aiAgentStartProblem('k1', new Set(['k1']), [])!, /already running/);
		assert.strictEqual(aiAgentStartProblem('k1', new Set(['k2']), ['outer']), undefined);
		assert.match(aiAgentStartProblem('k3', new Set(), ['a', 'b'])!, /nest too deep \(more than 2.*a -> b -> k3/);
		const frames = [{ kind: 'ticket' as const, key: 'T-1', label: 'Ticket T-1' }, { kind: 'ai_agent' as const, key: '/ws/T-1#agent', label: 'AI Agent' }, { kind: 'ticket' as const, key: 'T-2', label: 'Ticket T-2' }];
		assert.deepStrictEqual(callChainTicketIds(frames), ['T-1', 'T-2']);
		assert.deepStrictEqual(callChainAiAgentKeys(frames), ['/ws/T-1#agent']);
		// AI Agent frames are not sub-workflow recursion
		assert.strictEqual(checkSubWorkflowCall(frames, { kind: 'ai_agent', key: '/ws/T-1#agent', label: 'AI Agent' }), undefined);
	});

	test('settings: defaults (Medium, read, children, 20 / 600 / 400000, text); ticket wins; limits clamped', () => {
		const d = effectiveAiAgentConfig({}, {});
		assert.deepStrictEqual([d.agentEffort, [...d.agentTools], d.agentScope, d.agentMaxSteps, d.agentTimeLimitSec, d.agentMaxTokens, d.agentAnswerFormat], ['medium', ['read'], 'children', 20, 600, 400000, 'text']);
		const t = effectiveAiAgentConfig(pickAiAgentConfig({ agentGoal: 'T', agentEffort: 'low', agentMaxSteps: 99, targetModel: 'm1', targetProvider: 'openai' }), pickAiAgentConfig({ agentGoal: 'mine', agentEffort: 'HIGH', agentTools: ['read', 'edit_tickets', 'bogus'], agentMaxSteps: '5', targetCredentialId: 'c2' }));
		assert.deepStrictEqual([t.agentGoal, t.agentEffort, [...t.agentTools], t.agentMaxSteps], ['mine', 'high', ['read', 'edit_tickets'], 5]);
		// the ticket's own model choice is kept together (credential without the template's model)
		assert.deepStrictEqual([t.targetCredentialId, t.targetModel, t.targetProvider], ['c2', undefined, undefined]);
		assert.strictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ agentMaxSteps: 99 }), {}).agentMaxSteps, 50);
		assert.deepStrictEqual(aiAgentConfigProblems({ agentMaxSteps: 0, agentTools: ['read', 'run', 'bogus'], agentGoal: 'use {{credential:Mail/password}}' }).map(p => p.split(' ')[0]), ['\'agentMaxSteps\'', '\'agentTools\'', '\'agentGoal\'']);
		assert.deepStrictEqual(aiAgentConfigProblems({ agentMaxSteps: 10, agentTools: ['read', 'edit_tickets'] }), []);
		assert.deepStrictEqual(parseJsonAnswer('```json\n{"a": 1}\n```').value, { a: 1 });
		assert.match(parseJsonAnswer('not json').error!, /not valid JSON/);
	});

	test('reasoning strength mapping per provider and model', () => {
		assert.strictEqual(anthropicThinkingKind('claude-opus-4-6'), 'adaptive');
		assert.strictEqual(anthropicThinkingKind('claude-haiku-5-5'), 'adaptive');
		assert.strictEqual(anthropicThinkingKind('claude-fable-5-1'), 'adaptive');
		assert.strictEqual(anthropicThinkingKind('claude-haiku-4-5-20251001'), 'budget');
		assert.strictEqual(anthropicThinkingKind('claude-opus-4-20250514'), 'budget');
		assert.strictEqual(anthropicThinkingKind('claude-3-7-sonnet-20250219'), 'budget');
		assert.strictEqual(anthropicThinkingKind('claude-3-5-haiku-20241022'), 'none');
		assert.strictEqual(geminiThinkingKind('gemini-2.5-pro'), 'budget');
		assert.strictEqual(geminiThinkingKind('gemini-4-neon'), 'level');
		assert.strictEqual(geminiThinkingKind('gemini-2.0-flash'), 'none');
		assert.deepStrictEqual(effortParamsFor('openai', 'o4-mini', 'low').chat, { reasoning_effort: 'low' });
		assert.deepStrictEqual(effortParamsFor('openai', 'gpt-5.5', 'high').responses, { effort: 'high' });
		assert.deepStrictEqual(effortParamsFor('aliyun', 'qwen-plus', 'medium').chat, { enable_thinking: true, thinking_budget: 8192 });
		assert.strictEqual(effortParamsFor('aliyun', 'qwen-max', 'high').support, 'no');
		assert.deepStrictEqual(effortParamsFor('anthropic', 'claude-opus-5-5', 'default'), { support: 'yes' });
		assert.ok(isEffortKnownUnsupported('openai', 'gpt-4o') && !isEffortKnownUnsupported('openai', 'gpt-5.5') && !isEffortKnownUnsupported(undefined, undefined));
		assert.ok(isEffortRejection(400, 'Unknown parameter: reasoning_effort'));
		assert.ok(isEffortRejection(400, 'thinking is not supported for this model'));
		assert.ok(!isEffortRejection(401, 'reasoning'));
		assert.ok(!isEffortRejection(400, 'messages too long'));
	});

	test('ticket value of an AI Agent card (updateTicket /Custom, createTicket custom_values): checked keys; run keys accepted', () => {
		const ok = { agentGoal: 'g', agentEffort: 'high', agentTools: ['read', 'edit_tickets'], agentScope: 'ticket', agentMaxSteps: 5 };
		assert.strictEqual(checkRunnableCardValue('ai_agent', ok, '/Custom/AI Agent'), ok);
		const withRun = { ...ok, output: 'x', trace: [], usage: { input: 1, output: 1, total: 2 }, stopReason: 'done', notices: [], lastExecuted: 'now' };
		assert.strictEqual(checkRunnableCardValue('ai_agent', withRun, '/Custom/AI Agent'), withRun);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentEffort: 'max' }, 'X'), /'agentEffort' must be one of default \| low \| medium \| high/);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentGol: 'typo' }, 'X'), /unknown key\(s\) 'agentGol'/);
		assert.strictEqual((checkRunnableCardValue('ai_agent', { agentTools: ['delete_tickets', 'edit_templates', 'run', 'workspaces'] }, 'X') as { agentTools: string[] }).agentTools.length, 4);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentTools: ['web'] }, 'X'), /unknown tool group "web"/);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentMaxSteps: 500 }, 'X'), /from 1 to 50/);
		assert.match(runnableCardValuesToolText(), /- ai_agent: agentGoal \(text/);
		// the prompt card has no Agent mode any more
		assert.throws(() => checkRunnableCardValue('prompt', { targetMode: 'agent' }, 'X'), /unknown key\(s\) 'targetMode'/);
		const spec = getComponentSpec('ai_agent')!;
		assert.strictEqual(spec.displayName, 'AI Agent');
		assert.strictEqual(getComponentSpec('prompt')!.displayName, 'AI Prompt');
		assert.ok(!getComponentSpec('prompt')!.props.some(p => ['targetMode', 'targetAgentId', 'targetAgentName'].includes(String(p.name))));
	});
});
