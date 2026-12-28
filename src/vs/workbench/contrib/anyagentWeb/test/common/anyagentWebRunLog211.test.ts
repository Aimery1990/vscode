/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aiAgentCardsWithRuns } from '../../common/anyagentWebAiAgent.js';
import { agentCardStateForWeb } from '../../common/anyagentWebCardRun.js';
import { planAnyAgentWebRequest } from '../../common/anyagentWebRequests.js';
import { webRunLogPart, withoutQuizSteps } from '../../common/anyagentWebRunLog.js';

suite('UI-211 the runs of an AI Agent card in AnyAgent Web', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the calls: whose card, which run of the list', () => {
		const card = { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: 'agent_1' };
		const of = { workspaceId: 'W-0000', ticketId: 'W-0001', cardId: 'agent_1' };
		assert.deepStrictEqual(planAnyAgentWebRequest('agent.runs', card), { kind: 'agentRuns', of });
		assert.deepStrictEqual(planAnyAgentWebRequest('agent.runs', { ...card, node_id: 'n1' }), { kind: 'agentRuns', of: { ...of, nodeId: 'n1' } });
		assert.deepStrictEqual(planAnyAgentWebRequest('agent.runLog', { ...card, run_id: 'a:1', copy: 'c', to: 5, path: '/etc/passwd' }), { kind: 'agentRunLog', of, request: { runId: 'a:1', copy: 'c', to: 5 } });
		assert.deepStrictEqual(planAnyAgentWebRequest('agent.graph', { ...card, task: 'T1', open: ['s:T1/S1'], width: 360, known: '1.2', other: 1 }), { kind: 'agentGraph', of, request: { task: 'T1', open: ['s:T1/S1'], width: 360, known: '1.2' } });
		for (const bad of [['agent.graph', { ...card, card_id: '' }], ['agent.graph', { ...card, open: 's:T1/S1' }], ['agent.graph', { ...card, open: Array(201).fill('a') }], ['agent.graph', { ...card, task: 1 }], ['agent.graph', { ...card, width: 1e9 }], ['agent.runs', { ...card, card_id: '' }], ['agent.runLog', card], ['agent.runLog', { ...card, run_id: 'a', from: -1 }]] as const) {
			assert.strictEqual(planAnyAgentWebRequest(bad[0], bad[1]).kind, 'error');
		}
	});

	test('the parts of a record join to the whole text, forwards and backwards, cut at empty lines', () => {
		const text = Array.from({ length: 400 }, (_, i) => `**Step ${i}** text\n\n    ${'x'.repeat(i % 90)}\n`).join('\n');
		const start = text.indexOf('**Step 200**');
		const parts = [webRunLogPart(text, { from: start }, 3000)];
		while (parts[parts.length - 1].to < text.length) {
			parts.push(webRunLogPart(text, { from: parts[parts.length - 1].to }, 3000));
		}
		while (parts[0].from > 0) {
			parts.unshift(webRunLogPart(text, { to: parts[0].from }, 3000));
		}
		assert.strictEqual(parts.map(p => p.text).join(''), text);
		assert.ok(parts.length > 8 && parts.every(p => p.text.length <= 3000 && p.total === text.length));
		assert.ok(parts.slice(0, -1).every(p => p.text.endsWith('\n\n') || p.to === start));
		assert.strictEqual(webRunLogPart('x'.repeat(100), {}, 30).to, 30, 'one long line');
	});

	test('a step with the answers of a Quiz card keeps its first line only', () => {
		const text = 'Head\n\n**Step 1** · create\n\n    {"quizQuestions": [{"id": "q", "correct": ["a"]}]}\n\n**Step 2** · read\n\n    fine\n';
		const safe = withoutQuizSteps(text);
		assert.ok(safe.startsWith('Head\n') && /\*\*Step 1\*\* · create\n\nQuiz questions/.test(safe) && !safe.includes('correct') && safe.includes('    fine'));
		assert.strictEqual(withoutQuizSteps('Head\n\n**Step 2** · read\n\n    fine\n'), 'Head\n\n**Step 2** · read\n\n    fine\n');
	});

	test('which cards have runs; the steps of the earlier rounds of a running card', () => {
		const field = (id: string) => ({ id, label: id, type: 'ai_agent' });
		const ticket = { schema_definition: { fields: [...['log', 'saved', 'going', 'never', 'failed'].map(field), { id: 'prompt', type: 'prompt' }] }, self_defined_data: { saved: { stopReason: 'done', steps: 3 }, failed: { stopReason: 'error', steps: 0 } } };
		assert.deepStrictEqual(aiAgentCardsWithRuns(ticket, ['log.20261224-100000.log.jsonl', 'going.progress.json', 'prompt.20261224-100000.log.jsonl']), ['log', 'saved', 'going']);
		const live = { startedAt: 0, maxSteps: 0, step: 3, toolCalls: 1, tokens: 1, text: '' };
		assert.deepStrictEqual([agentCardStateForWeb({ ...live, earlierSteps: 690 }, t => t).earlier_steps, Object.keys(agentCardStateForWeb(live, t => t)).includes('earlier_steps')], [690, false]);
	});
});
