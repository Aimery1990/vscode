/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, AgentLoopEvent, EMPTY_ANSWER_NOTICE, EMPTY_ANSWER_NUDGE, IAgentLoopCallbacks, IAgentLoopProvider, IAgentLoopRequest } from '../../common/agentLoop.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { agentCentralEmptyAnswerMessage } from '../../../centeredChat/common/agentCentralHistory.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-165 (ANYAG-0734): in Agent Central the model read a workflow and nine template lists, then replied with nothing
 * (no text, no tool call) and the answer ended silently. An empty reply after tool calls now gets one nudge (a user
 * message: go on with tools or answer); a second empty reply ends the run with `emptyAnswer` (Agent Central adds a plain
 * line). An empty reply without any tool call, and CI-141's onAnswer retry, stay as they were.
 */
suite('CI-165 empty answer after tool calls', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = 'sk-test-secret-key-1234567890';
	const p = (providerId: string, model: string): IAgentLoopProvider => ({ providerId, model, apiKey: KEY, baseUrl: providerId === 'custom-openai' ? 'http://127.0.0.1:1/v1' : undefined });
	const openai = p('custom-openai', 'qwen3.7-flash');
	const tools = [{ name: 'anyagent_get_workflow', description: 'read', inputSchema: { type: 'object', properties: {} } }];
	const req = (provider: IAgentLoopProvider, over: Partial<IAgentLoopRequest> = {}): IAgentLoopRequest => ({ provider, systemPrompt: 'SYS', userMessage: 'Fix the templates', tools, effort: 'default' as AgentEffort, maxSteps: 20, ...over });
	const run = async (replies: ScriptedReply[], provider = openai, over: Partial<IAgentLoopRequest> = {}, extra: Partial<IAgentLoopCallbacks> = {}) => {
		const transport = new FakeLlmTransport(replies);
		const events: AgentLoopEvent[] = [];
		const result = await runAgentLoop(transport, req(provider, over), {
			invokeTool: async c => ({ text: JSON.stringify({ ok: true, tool: c.name }) }),
			onEvent: e => events.push(e),
			...extra
		}, CancellationToken.None);
		return { result, transport, events };
	};
	const read: ScriptedReply = { tools: [{ name: 'anyagent_get_workflow', args: { ticket_id: 'DEMO-0012' } }] };

	test('one empty reply after a tool call: the model is told to go on, and its answer ends the run normally', async () => {
		const { result, transport } = await run([read, { text: '' }, { text: 'Added the Inputs.' }]);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.finalText, 'Added the Inputs.');
		assert.strictEqual(result.steps, 3);
		assert.strictEqual(result.emptyAnswer, undefined);
		assert.deepStrictEqual(result.notices, []);
		const third = transport.requests[2].body.messages as { role: string; content: string }[];
		assert.deepStrictEqual(third.map(m => m.role), ['system', 'user', 'assistant', 'tool', 'user']);
		assert.strictEqual(third[4].content, EMPTY_ANSWER_NUDGE);
	});

	test('the nudge counts as a step and the model may go on with tools', async () => {
		const { result } = await run([read, { text: '  \n' }, read, { text: 'Done now.' }]);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.steps, 4);
		assert.strictEqual(result.toolCalls, 2);
		assert.strictEqual(result.finalText, 'Done now.');
	});

	test('two empty replies: the run ends with emptyAnswer and a notice (never a silent end); only one nudge per run', async () => {
		const { result, transport, events } = await run([read, { text: '' }, read, { text: '' }, { text: 'never asked' }]);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.emptyAnswer, true);
		assert.strictEqual(result.steps, 4);
		assert.strictEqual(transport.requests.length, 4);
		assert.deepStrictEqual(result.notices, [EMPTY_ANSWER_NOTICE]);
		assert.ok(events.some(e => e.kind === 'notice' && e.text === EMPTY_ANSWER_NOTICE));
		const nudges = (transport.requests[3].body.messages as { role: string; content: string }[]).filter(m => m.content === EMPTY_ANSWER_NUDGE);
		assert.strictEqual(nudges.length, 1);
	});

	test('an empty reply without any tool call is unchanged (done, no nudge)', async () => {
		const { result, transport } = await run([{ text: '' }, { text: 'never asked' }]);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.steps, 1);
		assert.strictEqual(transport.requests.length, 1);
		assert.strictEqual(result.emptyAnswer, undefined);
	});

	test('the nudge stays within the step limit', async () => {
		const { result } = await run([read, { text: '' }, { text: 'never asked' }], openai, { maxSteps: 2 });
		assert.strictEqual(result.stopReason, 'max_steps');
		assert.strictEqual(result.steps, 2);
	});

	test('CI-141: an onAnswer retry still goes first (an empty JSON answer gets the schema message, not the nudge)', async () => {
		const seen: string[] = [];
		const { result, transport } = await run([read, { text: '' }, { text: '{"ok":true}' }], openai, {}, {
			onAnswer: text => { seen.push(text); return text.trim() ? undefined : 'Your answer was not accepted: no answer.'; }
		});
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.finalText, '{"ok":true}');
		assert.deepStrictEqual(seen, ['', '{"ok":true}']);
		const third = transport.requests[2].body.messages as { role: string; content: string }[];
		assert.strictEqual(third[third.length - 1].content, 'Your answer was not accepted: no answer.');
		assert.ok(!third.some(m => m.content === EMPTY_ANSWER_NUDGE));
	});

	test('Anthropic: the nudge joins the tool results turn (user / assistant keep alternating)', async () => {
		const { result, transport } = await run([read, { text: '' }, { text: 'ok' }], p('anthropic', 'claude-opus-5-5'));
		assert.strictEqual(result.finalText, 'ok');
		const msgs = transport.requests[2].body.messages as { role: string; content: string | { type: string; text?: string }[] }[];
		assert.deepStrictEqual(msgs.map(m => m.role), ['user', 'assistant', 'user']);
		const last = msgs[2].content as { type: string; text?: string }[];
		assert.deepStrictEqual(last.map(b => b.type), ['tool_result', 'text']);
		assert.strictEqual(last[1].text, EMPTY_ANSWER_NUDGE);
	});

	test('Gemini: the nudge joins the function responses turn', async () => {
		const { result, transport } = await run([read, { text: '' }, { text: 'ok' }], p('gemini', 'gemini-2.5-flash'));
		assert.strictEqual(result.finalText, 'ok');
		const contents = transport.requests[2].body.contents as { role: string; parts: { text?: string; functionResponse?: unknown }[] }[];
		assert.deepStrictEqual(contents.map(c => c.role), ['user', 'model', 'user']);
		assert.ok(contents[2].parts[0].functionResponse);
		assert.strictEqual(contents[2].parts[1].text, EMPTY_ANSWER_NUDGE);
	});

	test('Agent Central line: one plain sentence with "continue"', () => {
		assert.match(agentCentralEmptyAnswerMessage(), /^\*\*The AI stopped without an answer\.\*\* Say "continue"/);
	});
});
