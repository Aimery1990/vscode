/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { cardAiAgentConfig, effectiveAiAgentConfig, pickAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';
import { DEFAULT_AI_AGENT_PERMISSIONS, summarizePermissions } from '../../../aiAgent/common/aiAgentToolGroups.js';
import { addAiAgentSettingsForWeb, aiAgentSettingsForWeb, copyFieldsWithoutRunDetails, withoutRunDetailsForWeb } from '../../common/anyagentWebAiAgent.js';

suite('AnyAgent Web: AI Agent card settings come resolved from the computer (CI-244 / C5)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const structure = { id: 'agent', label: 'Agent', type: 'ai_agent', agentGoal: 'Structure goal', agentTools: ['tickets.read'], agentToolsVersion: 2, agentScope: 'ticket', agentMaxSteps: 7 };
	const staleValue = JSON.stringify({ agentGoal: 'Old copied goal', agentTools: ['tickets.read', 'commands.run'], agentToolsVersion: 2, agentScope: 'workspace', agentMaxSteps: 99, output: 'hi', stopReason: 'done' });

	test('a Freestyle card: the structure wins over settings copied into the value (CI-236 rule)', () => {
		const s = aiAgentSettingsForWeb(structure, staleValue, true);
		assert.deepStrictEqual(s, { goal: 'Structure goal', tools: ['tickets.read'], tools_summary: 'Tickets: read', scope: 'ticket', scope_label: 'This ticket', max_steps: 7 });
	});

	test('a template ticket: the ticket value wins over the template', () => {
		const s = aiAgentSettingsForWeb(structure, staleValue, false);
		assert.strictEqual(s.goal, 'Old copied goal');
		assert.deepStrictEqual(s.tools, ['tickets.read', 'commands.run']);
		assert.strictEqual(s.scope_label, 'Whole workspace');
		assert.strictEqual(s.max_steps, 99);
	});

	test('the same as the panel and the run compute (one rule)', () => {
		for (const freestyle of [true, false]) {
			const run = effectiveAiAgentConfig(cardAiAgentConfig(pickAiAgentConfig(structure), pickAiAgentConfig(JSON.parse(staleValue)), freestyle), {});
			const s = aiAgentSettingsForWeb(structure, staleValue, freestyle);
			assert.deepStrictEqual(s.tools, run.agentTools);
			assert.strictEqual(s.goal, run.agentGoal);
			assert.strictEqual(s.max_steps, run.agentMaxSteps ?? null);
		}
	});

	test('nothing set: the desktop defaults, No limit is null', () => {
		const s = aiAgentSettingsForWeb({ id: 'a', type: 'ai_agent' }, undefined, false);
		assert.deepStrictEqual(s.tools, [...DEFAULT_AI_AGENT_PERMISSIONS]);
		assert.strictEqual(s.tools_summary, summarizePermissions(DEFAULT_AI_AGENT_PERMISSIONS));
		assert.strictEqual(s.scope, 'children');
		assert.strictEqual(s.max_steps, null);
		assert.strictEqual(s.goal, '');
	});

	test('a getTicket answer gets ai_agent_settings keyed by card id (value read by title, then id)', () => {
		const result: Record<string, unknown> = {
			ticket_type: 'freestyle',
			schema_definition: { fields: [{ id: 'notes', label: 'Notes', type: 'text' }, structure] },
			self_defined_data: { Agent: staleValue }
		};
		addAiAgentSettingsForWeb(result);
		const map = result.ai_agent_settings as Record<string, { goal: string }>;
		assert.deepStrictEqual(Object.keys(map), ['agent']);
		assert.strictEqual(map.agent.goal, 'Structure goal');
		const noSchema: Record<string, unknown> = { ticket_type: 'task', self_defined_data: {} };
		addAiAgentSettingsForWeb(noSchema);
		assert.deepStrictEqual(noSchema.ai_agent_settings, {});
	});

	test('UI-208: a large ticket goes without the step data of its runs; the answer, the numbers and Continue stay', () => {
		const run = { stopReason: 'timeout', output: 'Partial.', steps: 1000, toolCalls: 1000, trace: [{ text: 'x'.repeat(1000) }], intent: { v: 1 }, progress: { text: 'y'.repeat(1000) } };
		const slim = { stopReason: 'timeout', output: 'Partial.', steps: 1000, toolCalls: 1000, progress: { saved: true } };
		const other = '{"trace":["not a run"]}';
		const out = withoutRunDetailsForWeb({ ticket_id: 'A-0001', self_defined_data: { Agent: run, Text: JSON.stringify(run), Other: other, Note: 'n' } });
		assert.deepStrictEqual(out, { ticket_id: 'A-0001', self_defined_data: { Agent: slim, Text: JSON.stringify(slim), Other: other, Note: 'n' } });
	});

	test('CI-290: the changes of a run and the copy JSON do not carry the step data either', () => {
		const run = { stopReason: 'done', output: 'Full answer.', steps: 3, trace: [{ text: 'x' }], intent: { v: 1, items: [] }, changes: [{ id: 'a' }], progress: { text: 'y' } };
		const short = { stopReason: 'done', output: 'Full answer.', steps: 3 };
		const page = withoutRunDetailsForWeb({ self_defined_data: { Agent: run } }).self_defined_data as Record<string, Record<string, unknown>>;
		assert.strictEqual(page.Agent.changes, undefined);
		const other = '{"changes":["not a run"]}';
		assert.deepStrictEqual(copyFieldsWithoutRunDetails({ Agent: run, Text: JSON.stringify(run), Other: other, Note: 'n' }), { Agent: short, Text: JSON.stringify(short), Other: other, Note: 'n' });
	});

	test('AI-07: what a finished run left open stays, so that a large ticket does not show "Done" for it', () => {
		const items = [{ n: 1, text: 'x'.repeat(1000), state: 'done', attempts: [] }, { n: 2, text: 'Write b.txt', state: 'open', leftOut: 'It was not finished' }];
		const out = withoutRunDetailsForWeb({ self_defined_data: { Agent: { stopReason: 'done', output: 'Part.', intent: { v: 1, goal: 'g', ended: true, items, testsNotRun: ['npm test', 'npm run lint'], job: {} } } } });
		assert.deepStrictEqual(out.self_defined_data, { Agent: { stopReason: 'done', output: 'Part.', intent: { v: 1, ended: true, items: [{ n: 1, state: 'done' }, { n: 2, state: 'open', leftOut: true }], testsNotRun: ['npm test'] } } });
	});
});
