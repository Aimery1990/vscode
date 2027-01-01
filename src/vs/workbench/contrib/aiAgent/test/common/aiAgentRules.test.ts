/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_CENTRAL_ONLY_TOOL_IDS, AGENT_CENTRAL_TOOL_IDS } from '../../../centeredChat/common/agentCentralTools.js';
import { effortParamsFor, isEffortRejection, isThinkingKnown } from '../../common/agentEffort.js';
import { aiAgentConfigProblems, effectiveAiAgentConfig, parseJsonAnswer, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { aiAgentStartProblem, checkAiAgentToolCall, IAiAgentGuardContext } from '../../common/aiAgentGuard.js';
import { AI_AGENT_PERMISSIONS, allowedToolIds, DEFAULT_AI_AGENT_PERMISSIONS, permissionAt, permissionsChangeThings, permissionsOfTool, summarizePermissions } from '../../common/aiAgentToolGroups.js';
import { validateComponentConfig } from '../../../customModules/common/componentConfigSchema.js';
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

	test('permissions (CI-143): every Agent Central tool is in a permission; only the template write tool is in two; defaults', () => {
		for (const id of AGENT_CENTRAL_TOOL_IDS) {
			const perms = permissionsOfTool(id);
			// CI-161: the memory tools are Agent Central only (no AI Agent card uses memory)
			// CI-188: anyagent_write_file is in Create files and Change files (a new file vs an existing one)
			// CI-297: anyagent_copy_lines too, for the same reason
			// CI-189: the component catalog tools are in Read templates and Run components
			// CI-202: anyagent_run_component is in Run components and Read tickets (read-only components)
			const expected = AGENT_CENTRAL_ONLY_TOOL_IDS.includes(id) ? 0 : ['anyagent_generate_custom_module', 'anyagent_write_file', 'anyagent_copy_lines', 'anyagent_list_components', 'anyagent_get_component_spec', 'anyagent_validate_component_config', 'anyagent_run_component', 'anyagent_edit_components'].includes(id) ? 2 : 1;
			assert.strictEqual(perms.length, expected, `${id} is in ${perms.length} permissions`);
		}
		// CI-189: no Central-only tools any more (the card has the memory tools under "Memory")
		assert.deepStrictEqual([...AGENT_CENTRAL_ONLY_TOOL_IDS], []);
		const all = AI_AGENT_PERMISSIONS.flatMap(p => p.tools);
		assert.deepStrictEqual(all.filter(id => !AGENT_CENTRAL_TOOL_IDS.includes(id)), []);
		assert.deepStrictEqual(AI_AGENT_PERMISSIONS.map(p => p.id), ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.delete', 'tickets.run', 'templates.read', 'templates.create', 'templates.change', 'templates.delete', 'workspaces.read', 'workspaces.add', 'files.read', 'files.create', 'files.change', 'files.delete', 'commands.run', 'memory.read', 'memory.change', 'components.run', 'ssh.run', 'web.request', 'mcp.use', 'web.use']);
		assert.deepStrictEqual(AI_AGENT_PERMISSIONS.filter(p => p.scoped).map(p => p.id), ['tickets.create', 'tickets.change', 'tickets.delete', 'tickets.run']);
		assert.deepStrictEqual(AI_AGENT_PERMISSIONS.filter(p => !p.changes).map(p => p.id), ['tickets.read', 'templates.read', 'workspaces.read', 'files.read', 'memory.read']);
		assert.deepStrictEqual([...DEFAULT_AI_AGENT_PERMISSIONS], ['tickets.read', 'tickets.create', 'tickets.run', 'templates.read', 'files.read', 'memory.read']); // CI-171, CI-197
		// no tool runs a template: the grid cell Templates / Run stays empty
		assert.strictEqual(permissionAt('templates', 'run'), undefined);
		assert.strictEqual(permissionsOfTool('anyagent_delete_ticket')[0].id, 'tickets.delete');
		assert.ok(!permissionsChangeThings(['tickets.read', 'templates.read']) && permissionsChangeThings(['tickets.read', 'tickets.change']));
		const allowed = allowedToolIds(['tickets.read', 'tickets.delete']);
		assert.ok(allowed.has('anyagent_get_ticket_data') && allowed.has('anyagent_delete_ticket') && !allowed.has('anyagent_update_ticket') && !allowed.has('anyagent_run_ticket') && !allowed.has('anyagent_list_custom_modules'));
		assert.strictEqual(summarizePermissions(['tickets.read', 'tickets.create', 'tickets.change', 'templates.read']), 'Tickets: read, create, change · Templates: read');
		assert.strictEqual(summarizePermissions(['templates.delete', 'workspaces.add']), 'Templates: delete · Add workspaces');
		assert.match(summarizePermissions([]), /^No tools/);
	});

	const WS = '/ws';
	const folders: Record<string, string> = { 'ANYAG-0001': `${WS}/ANYAG-0001`, 'ANYAG-0002': `${WS}/ANYAG-0001/ANYAG-0002`, 'ANYAG-0009': `${WS}/ANYAG-0009` };
	const ctx = (over: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		permissions: ['tickets.read', 'tickets.create', 'tickets.change'], scope: 'children', cardLabel: 'AI Agent', ticketId: 'ANYAG-0001', ticketFolder: `${WS}/ANYAG-0001`,
		workspaceFolder: WS, workspaceCode: 'ANYAG', chainTicketIds: [],
		resolveTicketFolder: async ref => folders[ref.split('/').filter(Boolean).pop() ?? ''],
		...over
	});

	test('allow-list at run time: a tool of a permission that is not ticked is refused', async () => {
		assert.strictEqual(await checkAiAgentToolCall(ctx({ permissions: ['tickets.read'] }), 'anyagent_get_ticket_data', { ticket_id: 'ANYAG-0009' }), undefined);
		assert.match((await checkAiAgentToolCall(ctx({ permissions: ['tickets.read'] }), 'anyagent_list_custom_modules', {}))!, /"Read templates" is not ticked/);
		assert.match((await checkAiAgentToolCall(ctx({ permissions: ['tickets.read'] }), 'anyagent_update_ticket', { ticket_id: 'ANYAG-0001' }))!, /not allowed .*"Change tickets" is not ticked/);
		assert.match((await checkAiAgentToolCall(ctx({ permissions: ['tickets.read', 'tickets.change'] }), 'anyagent_create_ticket', { parent_ticket: 'ANYAG-0001', title: 'x' }))!, /"Create tickets" is not ticked/);
		assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_delete_ticket', { ticket_id: 'ANYAG-0002' }))!, /"Delete tickets" is not ticked/);
		assert.match((await checkAiAgentToolCall(ctx(), 'vscode_editFile', {}))!, /no AI Agent card can use it/);
	});

	test('templates (CI-143): Create needs a new template, Change an existing one; Delete and turn off are separate', async () => {
		const existing = new Set(['bug']);
		const t = (permissions: IAiAgentGuardContext['permissions'], known = true) => ctx({ permissions, templateExists: async id => known ? existing.has(id.toLowerCase()) : undefined });
		const gen = (id: string) => ({ module_id: id, module_name: id });
		assert.strictEqual(await checkAiAgentToolCall(t(['templates.create']), 'anyagent_generate_custom_module', gen('feature')), undefined);
		assert.match((await checkAiAgentToolCall(t(['templates.create']), 'anyagent_generate_custom_module', gen('Bug')))!, /template 'Bug' exists.*"Change templates" is not ticked/);
		assert.strictEqual(await checkAiAgentToolCall(t(['templates.change']), 'anyagent_generate_custom_module', gen('bug')), undefined);
		assert.match((await checkAiAgentToolCall(t(['templates.change']), 'anyagent_generate_custom_module', gen('feature')))!, /does not exist.*"Create templates" is not ticked/);
		assert.match((await checkAiAgentToolCall(t(['templates.change'], false), 'anyagent_generate_custom_module', gen('bug')))!, /could not tell whether the template 'bug' exists/);
		assert.strictEqual(await checkAiAgentToolCall(t(['templates.create', 'templates.change'], false), 'anyagent_generate_custom_module', gen('x')), undefined);
		assert.match((await checkAiAgentToolCall(t(['templates.create']), 'anyagent_generate_custom_module', { ...gen('feature'), workspace_id: 'OTHER' }))!, /only change templates of its own workspace/);
		assert.strictEqual(await checkAiAgentToolCall(t(['templates.change']), 'anyagent_toggle_custom_module_status', { module_id: 'bug', action: 'disable' }), undefined);
		assert.match((await checkAiAgentToolCall(t(['templates.change']), 'anyagent_delete_custom_module', { module_id: 'bug' }))!, /"Delete templates" is not ticked/);
		assert.strictEqual(await checkAiAgentToolCall(t(['templates.delete']), 'anyagent_delete_custom_module', { module_id: 'bug' }), undefined);
		assert.match((await checkAiAgentToolCall(t(['templates.delete']), 'anyagent_toggle_custom_module_status', { module_id: 'bug', action: 'disable' }))!, /"Change templates" is not ticked/);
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
		// CI-203 (B3): a workflow node (no ticket) works on the whole workspace, whatever scope the card names
		assert.strictEqual(await checkAiAgentToolCall(ctx({ ticketFolder: undefined, ticketId: undefined }), 'anyagent_update_ticket', upd('ANYAG-0002')), undefined);
		assert.match((await checkAiAgentToolCall(ctx({ ticketFolder: undefined, ticketId: undefined }), 'anyagent_update_ticket', { ...upd('OTHER-0001'), workspace_id: 'OTHER' }))!, /only change tickets of its own workspace/);
	});

	test('never: changing its own card, or running its own ticket or a ticket on the call chain', async () => {
		assert.match((await checkAiAgentToolCall(ctx({ scope: 'workspace' }), 'anyagent_update_ticket', { ticket_id: 'ANYAG-0001', updates: { '/Custom/AI Agent': '{}' } }))!, /cannot change its own card/);
		assert.match((await checkAiAgentToolCall(ctx({ permissions: ['tickets.read', 'tickets.change', 'tickets.run'] }), 'anyagent_run_ticket', { ticket_id: '/ANYAG-0001' }))!, /cannot run the ticket it runs in.*Call chain: ANYAG-0001 -> ANYAG-0001/);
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

	test('settings: defaults (Medium, CI-171 tickets.read + create + run + templates.read, children, CI-191 no step limit / AI-18 2 hours / no token limit, text); ticket wins; limits clamped', () => {
		const d = effectiveAiAgentConfig({}, {});
		assert.deepStrictEqual([d.agentEffort, [...d.agentTools], d.agentScope, d.agentMaxSteps, d.agentTimeLimitSec, d.agentMaxTokens, d.agentAnswerFormat], ['medium', ['tickets.read', 'tickets.create', 'tickets.run', 'templates.read', 'files.read', 'memory.read'], 'children', undefined, 7200, undefined, 'text']);
		const t = effectiveAiAgentConfig(pickAiAgentConfig({ agentGoal: 'T', agentEffort: 'low', agentMaxSteps: 199, targetModel: 'm1', targetProvider: 'openai' }), pickAiAgentConfig({ agentGoal: 'mine', agentEffort: 'HIGH', agentTools: ['tickets.read', 'tickets.change', 'bogus'], agentMaxSteps: '5', targetCredentialId: 'c2' }));
		// CI-197: a list saved before CI-197 (no agentToolsVersion) gets Read memory from the old switch (unset = on)
		assert.deepStrictEqual([t.agentGoal, t.agentEffort, [...t.agentTools], t.agentMaxSteps], ['mine', 'high', ['tickets.read', 'tickets.change', 'memory.read'], 5]);
		// the ticket's own model choice is kept together (credential without the template's model)
		assert.deepStrictEqual([t.targetCredentialId, t.targetModel, t.targetProvider], ['c2', undefined, undefined]);
		assert.strictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ agentMaxSteps: 199 }), {}).agentMaxSteps, 199);
		assert.strictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ agentMaxSteps: 100 }), {}).agentMaxSteps, 100);
		assert.deepStrictEqual(aiAgentConfigProblems({ agentMaxSteps: -1, agentTools: ['tickets.read', 'tickets.run', 'bogus'], agentGoal: 'use {{credential:Mail/password}}' }).map(p => p.split(' ')[0]), ['\'agentMaxSteps\'', '\'agentTools\'', '\'agentGoal\'']);
		assert.deepStrictEqual(aiAgentConfigProblems({ agentMaxSteps: 100, agentTools: ['tickets.read', 'tickets.change'] }), []);
		assert.deepStrictEqual(aiAgentConfigProblems({ agentMaxSteps: 101 }), [], 'CI-191: no upper bound');
		// AI-07: "0" is no limit for the other numbers, but not here
		assert.deepStrictEqual([0, -3, 0.5, 'many'].map(n => aiAgentConfigProblems({ agentConcurrentTasks: n })), ['0', '-3', '0.5', '"many"'].map(n => [`'agentConcurrentTasks' must be a whole number, 1 or more (got ${n})`]));
		assert.deepStrictEqual([1, 2, 60, '10', undefined].flatMap(n => aiAgentConfigProblems({ agentConcurrentTasks: n })), []);
		// AI-98: 0 is Default here, not "no limit"
		assert.deepStrictEqual([-1, 49_999, 60_000.5, 'big'].map(n => aiAgentConfigProblems({ agentContextTokens: n })), ['-1', '49999', '60000.5', '"big"'].map(n => [`'agentContextTokens' must be 0 (Default) or a whole number of tokens, at least 50000 (got ${n})`]));
		assert.deepStrictEqual([0, 50_000, 3_000_000, '300000', '', undefined].flatMap(n => aiAgentConfigProblems({ agentContextTokens: n })), []);
		assert.deepStrictEqual(parseJsonAnswer('```json\n{"a": 1}\n```').value, { a: 1 });
		assert.match(parseJsonAnswer('not json').error!, /not valid JSON/);
	});

	test('reasoning strength mapping per provider and model', () => {
		const of = (providerId: string, model: string, effort: 'default' | 'low' | 'medium' | 'high') => effortParamsFor({ providerId, model }, effort);
		assert.deepStrictEqual(of('anthropic', 'claude-opus-4-6', 'high').anthropic, { thinking: { type: 'adaptive' }, output_config: { effort: 'max' }, minMaxTokens: 64_000 });
		assert.deepStrictEqual(of('anthropic', 'claude-haiku-4-5-20251001', 'low').anthropic?.thinking, { type: 'enabled', budget_tokens: 1024 });
		assert.deepStrictEqual(of('gemini', 'gemini-4-neon', 'high').geminiThinkingConfig, { thinkingLevel: 'XHIGH' });
		assert.deepStrictEqual(of('openai', 'gpt-5.5', 'high').responses, { effort: 'xhigh' });
		assert.deepStrictEqual(of('aliyun', 'qwen-plus', 'medium').chat, { enable_thinking: true, thinking_budget: 8192 });
		for (const [providerId, model] of [['aliyun', 'qwen-max'], ['openai', 'gpt-4o'], ['anthropic', 'claude-3-5-haiku-20241022'], ['gemini', 'gemini-2.0-flash'], ['custom-openai', 'x']]) {
			assert.deepStrictEqual(of(providerId, model, 'high'), {}, `${model}: unknown, nothing is sent`);
			assert.ok(!isThinkingKnown({ providerId, model }));
		}
		assert.deepStrictEqual(of('anthropic', 'claude-opus-5-5', 'default'), {});
		assert.ok(isThinkingKnown({ providerId: 'openai', model: 'gpt-5.5' }) && !isThinkingKnown(undefined));
		assert.ok(isEffortRejection(400, 'Unknown parameter: reasoning_effort'));
		assert.ok(isEffortRejection(400, 'thinking is not supported for this model'));
		assert.ok(!isEffortRejection(401, 'reasoning'));
		assert.ok(!isEffortRejection(400, 'messages too long'));
	});

	test('ticket value of an AI Agent card (updateTicket /Custom, createTicket custom_values): checked keys; run keys accepted', () => {
		const ok = { agentGoal: 'g', agentEffort: 'high', agentTools: ['tickets.read', 'tickets.change'], agentScope: 'ticket', agentMaxSteps: 5 };
		assert.strictEqual(checkRunnableCardValue('ai_agent', ok, '/Custom/AI Agent'), ok);
		const withRun = { ...ok, output: 'x', trace: [], usage: { input: 1, output: 1, total: 2 }, stopReason: 'done', notices: [], lastExecuted: 'now' };
		assert.strictEqual(checkRunnableCardValue('ai_agent', withRun, '/Custom/AI Agent'), withRun);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentEffort: 'max' }, 'X'), /'agentEffort' must be one of default \| low \| medium \| high/);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentGol: 'typo' }, 'X'), /unknown key\(s\) 'agentGol'/);
		assert.strictEqual((checkRunnableCardValue('ai_agent', { agentTools: ['tickets.delete', 'templates.change', 'tickets.run', 'workspaces.add'] }, 'X') as { agentTools: string[] }).agentTools.length, 4);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentTools: ['web'] }, 'X'), /unknown permission ID "web"/);
		// CI-143: the IDs before CI-143 are errors that list the new IDs (updateTicket and generateCustomModule)
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentTools: ['read', 'edit_tickets'] }, 'X'), /unknown permission IDs "read", "edit_tickets"\. Use these IDs: tickets\.read, tickets\.create, tickets\.change, tickets\.delete, tickets\.run, templates\.read, templates\.create, templates\.change, templates\.delete, workspaces\.read, workspaces\.add/);
		const tplErrors = validateComponentConfig('ai_agent', { agentTools: ['read', 'run'], agentMaxSteps: -5 }, { writableRoles: ['config'], checkRequired: false, aiWrite: true, label: 'AI Agent' });
		assert.deepStrictEqual(tplErrors.map(e => e.prop), ['agentMaxSteps', 'agentTools']);
		assert.match(tplErrors[1].message, /^'AI Agent\.agentTools' has unknown permission IDs "read", "run"\. Use these IDs: tickets\.read/);
		assert.deepStrictEqual(validateComponentConfig('ai_agent', { agentTools: ['tickets.read', 'templates.create'], agentMaxSteps: 100 }, { writableRoles: ['config'], checkRequired: false, aiWrite: true }), []);
		assert.throws(() => checkRunnableCardValue('ai_agent', { agentMaxSteps: -5 }, 'X'), /must be 0 \(no limit\) or at least 1/);
		assert.match(runnableCardValuesToolText(), /- ai_agent: agentGoal \(text/);
		// the prompt card has no Agent mode any more
		assert.throws(() => checkRunnableCardValue('prompt', { targetMode: 'agent' }, 'X'), /unknown key\(s\) 'targetMode'/);
		const spec = getComponentSpec('ai_agent')!;
		assert.strictEqual(spec.displayName, 'AI Agent');
		assert.strictEqual(getComponentSpec('prompt')!.displayName, 'AI Prompt');
		assert.ok(!getComponentSpec('prompt')!.props.some(p => ['targetMode', 'targetAgentId', 'targetAgentName'].includes(String(p.name))));
	});
});
