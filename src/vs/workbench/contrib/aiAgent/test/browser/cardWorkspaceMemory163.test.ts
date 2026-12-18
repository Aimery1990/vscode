/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getComponentProps } from '../../../customModules/common/componentRegistry.js';
import { validateComponentConfig } from '../../../customModules/common/componentConfigSchema.js';
import { buildAiAgentSystemPrompt } from '../../browser/aiAgentCardRunner.js';
import { AI_AGENT_CONFIG_KEYS, effectiveAiAgentConfig, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { buildCardMemoryBlock, CARD_MEMORY_HEADING, cardMemoryDefault, isCardMemoryOn, loadCardMemoryBlock, withCardMemory, workspaceMemoryIndexUri } from '../../common/cardWorkspaceMemory.js';

/*
 * CI-163 (ANYAG-0704): "Use workspace memory" on the AI Agent and AI Prompt cards: off by default; on, the prompt gets the
 * workspace's MEMORY.md index with a line that it may be outdated; never memory tools; the AI sees the setting.
 */
suite('CI-163 card workspace memory', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const INDEX = '# Workspace memory\n\nOne line per memory. AnyAgent rebuilds this list from the memory files whenever a memory is added, changed or deleted.\n\n- [report-day](report-day.md) — Weekly reports go out on Friday\n- [prefix](prefix.md) — Ticket IDs start with M163\n';

	test('the block: the index lines only, a line that they may be outdated, read only', () => {
		const block = buildCardMemoryBlock(INDEX);
		assert.ok(block.startsWith(CARD_MEMORY_HEADING));
		assert.ok(block.includes('- [report-day](report-day.md) — Weekly reports go out on Friday'));
		assert.ok(block.includes('- [prefix](prefix.md) — Ticket IDs start with M163'));
		assert.ok(/may be outdated/.test(block));
		assert.ok(!block.includes('# Workspace memory') && !block.includes('AnyAgent rebuilds'));
		assert.ok(/cannot read, add or change memories/.test(block));
		assert.ok(/no saved memories/.test(buildCardMemoryBlock(undefined)));
		const many = Array.from({ length: 250 }, (_, i) => `- [m${i}](m${i}.md) — memory ${i}`).join('\n');
		const capped = buildCardMemoryBlock(many);
		assert.ok(capped.includes('- [m198](m198.md)') && !capped.includes('- [m199](m199.md)') && capped.includes('51 more memories are not listed here'));
	});

	test('the index file is <workspace>/.agents/memory/MEMORY.md; a missing file gives the "no memories" block', async () => {
		const root = URI.file('/ws/Space');
		assert.strictEqual(workspaceMemoryIndexUri(root).path, '/ws/Space/.agents/memory/MEMORY.md');
		assert.strictEqual(workspaceMemoryIndexUri(URI.file('/ws/Space/Space.code-workspace')).path, '/ws/Space/.agents/memory/MEMORY.md');
		const read: string[] = [];
		const block = await loadCardMemoryBlock(async uri => { read.push(uri.path); return INDEX; }, root);
		assert.deepStrictEqual(read, ['/ws/Space/.agents/memory/MEMORY.md']);
		assert.ok(block.includes('report-day'));
		assert.ok(/no saved memories/.test(await loadCardMemoryBlock(async () => { throw new Error('ENOENT'); }, root)));
	});

	test('AI Prompt: off -> the prompt as it is; on -> the memory block before it', () => {
		assert.strictEqual(withCardMemory('Summarize {x}.', undefined), 'Summarize {x}.');
		const on = withCardMemory('Summarize it.', buildCardMemoryBlock(INDEX));
		assert.ok(on.startsWith(CARD_MEMORY_HEADING) && on.endsWith('--- [PROMPT] ---\nSummarize it.'));
		assert.ok(isCardMemoryOn(true) && isCardMemoryOn('true'));
		assert.ok(!isCardMemoryOn(undefined) && !isCardMemoryOn(false) && !isCardMemoryOn('false') && !isCardMemoryOn('yes'));
	});

	test('CI-194: the switch defaults by card type: AI Agent on, AI Prompt off; an explicit value wins', () => {
		assert.strictEqual(cardMemoryDefault('ai_agent'), true);
		assert.strictEqual(cardMemoryDefault('ai_prompt'), false);
		assert.strictEqual(isCardMemoryOn(undefined, 'ai_agent'), true, 'ai_agent never set -> on');
		assert.strictEqual(isCardMemoryOn('', 'ai_agent'), true);
		assert.strictEqual(isCardMemoryOn(false, 'ai_agent'), false, 'ai_agent explicit false -> off');
		assert.strictEqual(isCardMemoryOn('false', 'ai_agent'), false);
		assert.strictEqual(isCardMemoryOn(true, 'ai_agent'), true);
		assert.strictEqual(isCardMemoryOn(undefined, 'ai_prompt'), false, 'ai_prompt never set -> off');
		assert.strictEqual(isCardMemoryOn(undefined), false, 'no type given = AI Prompt rule');
		assert.strictEqual(isCardMemoryOn(true, 'ai_prompt'), true);
	});

	test('AI Agent: the setting is on by default (CI-194); the ticket value wins; parsed from true / "true"', () => {
		assert.ok(AI_AGENT_CONFIG_KEYS.includes('useWorkspaceMemory'));
		assert.strictEqual(effectiveAiAgentConfig({}, {}).useWorkspaceMemory, true, 'never set -> on');
		assert.strictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ useWorkspaceMemory: false }), {}).useWorkspaceMemory, false, 'template explicit false -> off');
		assert.strictEqual(effectiveAiAgentConfig({}, pickAiAgentConfig({ useWorkspaceMemory: false })).useWorkspaceMemory, false, 'ticket explicit false -> off');
		assert.strictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ useWorkspaceMemory: false }), pickAiAgentConfig({ useWorkspaceMemory: true })).useWorkspaceMemory, true, 'ticket true wins over template false');
		assert.strictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ useWorkspaceMemory: true }), {}).useWorkspaceMemory, true);
		assert.strictEqual(effectiveAiAgentConfig(pickAiAgentConfig({ useWorkspaceMemory: true }), pickAiAgentConfig({ useWorkspaceMemory: false })).useWorkspaceMemory, false);
		assert.strictEqual(pickAiAgentConfig({ useWorkspaceMemory: 'true' }).useWorkspaceMemory, true);
		assert.strictEqual(pickAiAgentConfig({ useWorkspaceMemory: 'maybe' }).useWorkspaceMemory, undefined);
	});

	test('AI Agent system prompt: no memory block when off; the index when on; no memory tools either way', () => {
		const base = { config: effectiveAiAgentConfig({}, {}), cardLabel: 'AI Agent', ticket: { id: 'M163-0001', folder: '/ws/M163-0001' }, workspace: { folder: '/ws', code: 'M163' }, instructions: '' };
		const off = buildAiAgentSystemPrompt(base, ['anyagent_get_ticket_data']);
		assert.ok(!off.includes(CARD_MEMORY_HEADING) && !off.includes('report-day'));
		const on = buildAiAgentSystemPrompt({ ...base, memoryBlock: buildCardMemoryBlock(INDEX) }, ['anyagent_get_ticket_data']);
		assert.ok(on.includes(CARD_MEMORY_HEADING) && on.includes('- [report-day](report-day.md) — Weekly reports go out on Friday') && /may be outdated/.test(on));
		assert.ok(!/anyagent_memory_/.test(on), 'no memory tools are named');
	});

	test('the AI sees the setting in the card schema (both cards), default true for AI Agent / false for AI Prompt, and may write it', () => {
		for (const type of ['prompt', 'ai_agent']) {
			const prop = getComponentProps(type).find(p => p.name === 'useWorkspaceMemory');
			assert.ok(prop, type);
			assert.strictEqual(prop!.kind, 'boolean');
			assert.strictEqual(prop!.default, type === 'ai_agent', type);
			assert.deepStrictEqual(validateComponentConfig(type, { useWorkspaceMemory: true }, { checkRequired: false, aiWrite: true }), [], type);
			assert.ok(validateComponentConfig(type, { useWorkspaceMemory: 'sometimes' }, { checkRequired: false }).length > 0, type);
		}
	});
});
