/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getComponentProps } from '../../../customModules/common/componentRegistry.js';
import { validateComponentConfig } from '../../../customModules/common/componentConfigSchema.js';
import { buildMemoryPromptBlock, IMemoryPromptScopes, IMemoryRecord, MemoryScope } from '../../../centeredChat/common/agentMemory.js';
import { applyWorkflowEdits } from '../../../workflowsManager/common/workflowAiCanvas.js';
import { buildAiAgentSystemPrompt } from '../../browser/aiAgentCardRunner.js';
import { AI_AGENT_CONFIG_KEYS, AI_AGENT_TOOLS_VERSION, aiAgentTicks, effectiveAiAgentConfig, pickAiAgentConfig, settleAiAgentMemoryInValue, settleAiAgentMemoryTicks } from '../../common/aiAgentConfig.js';
import { allowedToolIds, DEFAULT_AI_AGENT_PERMISSIONS } from '../../common/aiAgentToolGroups.js';
import { aiAgentReadsMemory, buildCardMemoryText, CARD_MEMORY_HEADING, CARD_MEMORY_TEXT_LIMIT, isCardMemoryOn, withCardMemory } from '../../common/cardWorkspaceMemory.js';

/*
 * CI-197 (ANYAG-0860): the AI Agent card has one memory control, the "Read memory" tick (ticked by default): ticked, the
 * system prompt gets the memory list of the user and the workspace and the read tools come with it; not ticked, neither.
 * The old "Use workspace memory" switch is no longer shown or written; a card saved with it gets the tick from it. The AI
 * Prompt card keeps its switch (off by default) and sends the memory text, capped, with a note when some did not fit.
 */
suite('CI-197 one memory control', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const mem = (scope: MemoryScope, name: string, description: string, body: string, updated = '2026-12-19 10:00:00'): IMemoryRecord =>
		({ scope, name, description, body, updated, created: updated, type: 'preference', source: '', file: `/m/${name}.md` });
	const loaded = (user: IMemoryRecord[], ws: IMemoryRecord[]): IMemoryPromptScopes => ({
		enabled: true,
		scopes: [
			{ label: 'User memory', scope: 'user', folder: '/u', memories: user },
			{ label: 'Workspace memory of "M197" (workspace_id M197)', scope: 'workspace', folder: '/ws/.agents/memory', memories: ws }
		],
		note: 'For Workspace memory pass workspace_id "M197" to the memory tools.'
	});

	test('defaults: Read memory is ticked on a new card, Change memory is not', () => {
		assert.ok(DEFAULT_AI_AGENT_PERMISSIONS.includes('memory.read'));
		assert.ok(!DEFAULT_AI_AGENT_PERMISSIONS.includes('memory.change'));
		const tools = effectiveAiAgentConfig({}, {}).agentTools;
		assert.ok(aiAgentReadsMemory(tools));
		assert.ok((effectiveAiAgentConfig({}, {}) as unknown as Record<string, unknown>).useWorkspaceMemory === undefined, 'the resolved config has no switch any more');
		const ids = allowedToolIds(tools);
		for (const id of ['anyagent_memory_list', 'anyagent_memory_read', 'anyagent_search_chat_history']) {
			assert.ok(ids.has(id), id);
		}
		assert.ok(!ids.has('anyagent_memory_write'));
	});

	test('migration of cards with an explicit agentTools list: old switch unset / true -> Read ticked; false -> not', () => {
		const list = ['tickets.read', 'templates.read'];
		assert.deepStrictEqual(aiAgentTicks({}, pickAiAgentConfig({ agentTools: list })), ['tickets.read', 'templates.read', 'memory.read'], 'unset');
		assert.deepStrictEqual(aiAgentTicks({}, pickAiAgentConfig({ agentTools: list, useWorkspaceMemory: true })), ['tickets.read', 'templates.read', 'memory.read'], 'true');
		assert.deepStrictEqual(aiAgentTicks({}, pickAiAgentConfig({ agentTools: list, useWorkspaceMemory: 'true' })), ['tickets.read', 'templates.read', 'memory.read'], '"true"');
		assert.deepStrictEqual(aiAgentTicks({}, pickAiAgentConfig({ agentTools: list, useWorkspaceMemory: false })), ['tickets.read', 'templates.read'], 'false');
		// a person had ticked Read memory (CI-189) with the switch off: the tick stays
		assert.deepStrictEqual(aiAgentTicks({}, pickAiAgentConfig({ agentTools: [...list, 'memory.read'], useWorkspaceMemory: false })), ['tickets.read', 'templates.read', 'memory.read']);
		// once the ticks are saved after CI-197 the stored list wins (the old switch is not read)
		assert.deepStrictEqual(aiAgentTicks({}, pickAiAgentConfig({ agentTools: list, agentToolsVersion: AI_AGENT_TOOLS_VERSION })), ['tickets.read', 'templates.read']);
		assert.deepStrictEqual(aiAgentTicks({}, pickAiAgentConfig({ agentTools: list, agentToolsVersion: 2, useWorkspaceMemory: true })), ['tickets.read', 'templates.read']);
		// the run uses the same ticks
		assert.ok(aiAgentReadsMemory(effectiveAiAgentConfig({}, pickAiAgentConfig({ agentTools: list })).agentTools));
		assert.ok(!aiAgentReadsMemory(effectiveAiAgentConfig({}, pickAiAgentConfig({ agentTools: list, useWorkspaceMemory: false })).agentTools));
	});

	test('migration without a list: the switch acts on the inherited ticks (template list or the defaults)', () => {
		const template = pickAiAgentConfig({ agentTools: ['tickets.read', 'tickets.change'], agentToolsVersion: 2 });
		assert.deepStrictEqual(aiAgentTicks(template, pickAiAgentConfig({ useWorkspaceMemory: false })), ['tickets.read', 'tickets.change'], 'ticket off over a template list');
		assert.deepStrictEqual(aiAgentTicks(template, pickAiAgentConfig({ useWorkspaceMemory: true })), ['tickets.read', 'tickets.change', 'memory.read'], 'ticket on over a template list');
		assert.deepStrictEqual(aiAgentTicks(pickAiAgentConfig({ useWorkspaceMemory: false }), {}), DEFAULT_AI_AGENT_PERMISSIONS.filter(p => p !== 'memory.read'), 'template off, no lists');
		assert.deepStrictEqual(aiAgentTicks(pickAiAgentConfig({ useWorkspaceMemory: false }), pickAiAgentConfig({ useWorkspaceMemory: true })), [...DEFAULT_AI_AGENT_PERMISSIONS], 'ticket true wins over template false');
		// old values never break loading
		assert.strictEqual(pickAiAgentConfig({ useWorkspaceMemory: 'maybe' }).useWorkspaceMemory, undefined);
		assert.deepStrictEqual(aiAgentTicks({}, pickAiAgentConfig({ useWorkspaceMemory: 7 })), [...DEFAULT_AI_AGENT_PERMISSIONS]);
		assert.ok(AI_AGENT_CONFIG_KEYS.includes('agentToolsVersion'));
	});

	test('AI writes: a given list is kept, the old switch maps to the Read tick and is not kept', () => {
		// a list given by the AI is kept as given (no Read added), saved as a CI-197 list
		const a: Record<string, unknown> = { agentTools: ['tickets.read'] };
		settleAiAgentMemoryTicks(a, { agentTools: ['tickets.read'] });
		assert.deepStrictEqual(a, { agentTools: ['tickets.read'], agentToolsVersion: AI_AGENT_TOOLS_VERSION });
		// useWorkspaceMemory true / false from the AI ticks / unticks Read
		const b: Record<string, unknown> = { useWorkspaceMemory: false };
		settleAiAgentMemoryTicks(b, { useWorkspaceMemory: false });
		assert.deepStrictEqual(b, { agentTools: DEFAULT_AI_AGENT_PERMISSIONS.filter(p => p !== 'memory.read'), agentToolsVersion: 2 });
		const c: Record<string, unknown> = { agentTools: ['tickets.read'], useWorkspaceMemory: true };
		settleAiAgentMemoryTicks(c, { agentTools: ['tickets.read'], useWorkspaceMemory: true });
		assert.deepStrictEqual(c, { agentTools: ['tickets.read', 'memory.read'], agentToolsVersion: 2 });
		// a stored list from before CI-197 (old switch unset) gets Read when the AI changes something else
		const d: Record<string, unknown> = { agentGoal: 'new goal', agentTools: ['tickets.read'] };
		settleAiAgentMemoryTicks(d, { agentGoal: 'new goal' });
		assert.deepStrictEqual(d.agentTools, ['tickets.read', 'memory.read']);
		// nothing about tools or memory: nothing is added
		const e: Record<string, unknown> = { agentGoal: 'g' };
		settleAiAgentMemoryTicks(e, { agentGoal: 'g' });
		assert.deepStrictEqual(e, { agentGoal: 'g' });
		// a ticket value: with agentTools it is settled (JSON text stays text); without, it stays as it is
		assert.deepStrictEqual(JSON.parse(settleAiAgentMemoryInValue('{"agentTools":["tickets.read"],"useWorkspaceMemory":false}') as string), { agentTools: ['tickets.read'], agentToolsVersion: 2 });
		assert.deepStrictEqual(settleAiAgentMemoryInValue({ useWorkspaceMemory: false }), { useWorkspaceMemory: false });
		assert.strictEqual(settleAiAgentMemoryInValue('plain'), 'plain');
	});

	test('anyagent_edit_workflow: new card gets Read; useWorkspaceMemory false unticks it and is not stored; true ticks it', () => {
		let n = 0;
		const newId = (p: string) => `${p}_${++n}`;
		const base = { nodes: [{ id: 'start', type: 'circle', label: 'Start', x: 0, y: 0, width: 64, height: 64 }], links: [] };
		const r = applyWorkflowEdits(base, [
			{ op: 'add_node', id: 'n1', title: 'Look', cards: [{ type: 'ai_agent', title: 'Plain', settings: { agentGoal: 'Summarize the tickets.' } }] },
			{ op: 'add_link', from: 'start', to: 'n1' },
			{ op: 'add_card', node: 'n1', type: 'ai_agent', title: 'No Memory', settings: { agentGoal: 'Summarize.', useWorkspaceMemory: false } }
		], { newId });
		assert.ok(r.ok, r.error);
		const comp = (k: number) => (r.data!.nodes.find(x => x.id === 'n1')!.pipeline as { component: Record<string, unknown> }[])[k].component;
		assert.ok(aiAgentTicks({}, pickAiAgentConfig(comp(0))).includes('memory.read'), 'a new card reads memory');
		assert.ok(comp(1).useWorkspaceMemory === undefined, 'the old key is not stored');
		assert.ok(!aiAgentTicks({}, pickAiAgentConfig(comp(1))).includes('memory.read'), 'false unticks Read');
		const r2 = applyWorkflowEdits(r.data, [{ op: 'update_card', node: 'n1', card: 'No Memory', settings: { useWorkspaceMemory: true } }], { newId });
		assert.ok(r2.ok, r2.error);
		const c2 = (r2.data!.nodes.find(x => x.id === 'n1')!.pipeline as { component: Record<string, unknown> }[])[1].component;
		assert.ok(aiAgentTicks({}, pickAiAgentConfig(c2)).includes('memory.read') && c2.useWorkspaceMemory === undefined);
	});

	test('system prompt: the memory list (user + workspace) only when Read is ticked; read only without Change memory', () => {
		const block = buildMemoryPromptBlock(true, loaded([mem('user', 'reply-short', 'Keep answers short', 'b')], [mem('workspace', 'report-day', 'Weekly reports go out on Friday', 'b')]).scopes, undefined, { canChange: false });
		const base = { cardLabel: 'AI Agent', ticket: { id: 'M197-0001', folder: '/ws/M197-0001' }, workspace: { folder: '/ws', code: 'M197' }, instructions: '' };
		const readConfig = effectiveAiAgentConfig({}, {});
		const on = buildAiAgentSystemPrompt({ ...base, config: readConfig, memoryBlock: aiAgentReadsMemory(readConfig.agentTools) ? block : undefined }, [...allowedToolIds(readConfig.agentTools)]);
		assert.ok(on.includes('LONG-TERM MEMORY (read only)') && on.includes('- [report-day](report-day.md) — Weekly reports go out on Friday') && on.includes('- [reply-short](reply-short.md)'));
		assert.ok(on.includes('anyagent_memory_read') && /cannot add, change or delete memories/.test(on));
		assert.ok(!/anyagent_memory_write/.test(on), 'no write tool without Change memory');
		const offConfig = effectiveAiAgentConfig({}, pickAiAgentConfig({ agentTools: ['tickets.read'], agentToolsVersion: 2 }));
		const off = buildAiAgentSystemPrompt({ ...base, config: offConfig, memoryBlock: aiAgentReadsMemory(offConfig.agentTools) ? block : undefined }, [...allowedToolIds(offConfig.agentTools)]);
		assert.ok(!off.includes('LONG-TERM MEMORY') && !off.includes('report-day') && !/anyagent_memory_/.test(off));
		// with Change memory the block is the Agent Central one (write rules)
		assert.ok(/save it with anyagent_memory_write/.test(buildMemoryPromptBlock(true, [], undefined, { canChange: true })));
	});

	test('AI Prompt: the full memory text (user + workspace) before the prompt; switch off by default', () => {
		assert.ok(!isCardMemoryOn(undefined) && !isCardMemoryOn(false) && !isCardMemoryOn('false') && isCardMemoryOn(true) && isCardMemoryOn('true'));
		const t = buildCardMemoryText(loaded([mem('user', 'reply-short', 'Keep answers short', 'Answer in at most 3 lines. MARK-U197')], [mem('workspace', 'report-day', 'Weekly reports', 'Reports go out on Friday at 9. MARK-W197')]));
		assert.strictEqual(t.full, 2);
		assert.strictEqual(t.listed, 0);
		assert.strictEqual(t.note, undefined);
		assert.ok(t.block!.startsWith(CARD_MEMORY_HEADING) && t.block!.includes('MARK-U197') && t.block!.includes('MARK-W197') && /may be outdated/.test(t.block!));
		const sent = withCardMemory('Summarize it.', t.block);
		assert.ok(sent.startsWith(CARD_MEMORY_HEADING) && sent.endsWith('--- [PROMPT] ---\nSummarize it.'));
		assert.strictEqual(withCardMemory('Summarize it.', undefined), 'Summarize it.');
		// no memories: nothing is sent and no note
		assert.deepStrictEqual(buildCardMemoryText(loaded([], [])), { full: 0, listed: 0 });
		// memory turned off in Agent Central: nothing sent, a note says so
		const off = buildCardMemoryText({ enabled: false, scopes: [] });
		assert.ok(!off.block && /off in Agent Central/.test(off.note!));
	});

	test('AI Prompt: over the cap, as many as fit in full, the rest as names, and one plain note', () => {
		const big = (i: number) => mem('workspace', `big-${i}`, `Big memory ${i}`, `${'x'.repeat(6000)} END-${i}`, `2026-12-19 10:0${i}:00`);
		const t = buildCardMemoryText(loaded([], [big(1), big(2), big(3), big(4), big(5)]));
		assert.strictEqual(CARD_MEMORY_TEXT_LIMIT, 20000);
		assert.strictEqual(t.full, 3);
		assert.strictEqual(t.listed, 2);
		// newest first: 5, 4, 3 in full; 2 and 1 as index lines
		assert.ok(t.block!.includes('END-5') && t.block!.includes('END-4') && t.block!.includes('END-3'));
		assert.ok(!t.block!.includes('END-2') && t.block!.includes('- [big-2](big-2.md) — Big memory 2'));
		assert.strictEqual(t.note, 'Memory: 3 of 5 memories were sent in full; the other 2 did not fit in 20,000 characters, so only their names and descriptions were sent.');
		assert.ok(t.block!.length < CARD_MEMORY_TEXT_LIMIT + 2000);
	});

	test('the card schema: AI Prompt switch default false; AI Agent agentTools default has memory.read, the old switch is accepted', () => {
		const prompt = getComponentProps('prompt').find(p => p.name === 'useWorkspaceMemory')!;
		assert.strictEqual(prompt.default, false);
		assert.match(prompt.description, /full text/);
		const agent = getComponentProps('ai_agent');
		assert.deepStrictEqual(agent.find(p => p.name === 'agentTools')!.default, [...DEFAULT_AI_AGENT_PERMISSIONS]);
		const old = agent.find(p => p.name === 'useWorkspaceMemory')!;
		assert.strictEqual(old.default, undefined);
		assert.match(old.description, /memory\.read/);
		assert.deepStrictEqual(validateComponentConfig('ai_agent', { useWorkspaceMemory: false }, { checkRequired: false, aiWrite: true }), []);
		for (const p of agent) {
			assert.ok(!/never gets memory tools/.test(p.description), p.name);
		}
	});
});
