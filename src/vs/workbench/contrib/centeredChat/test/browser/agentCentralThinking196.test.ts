/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';
import { runAgentLoop } from '../../../aiAgent/browser/agentLoopEngine.js';
import { effortParamsFor } from '../../../aiAgent/common/agentEffort.js';
import { IAgentLoopProvider, IAgentLoopRequest, IAgentLoopTool } from '../../../aiAgent/common/agentLoop.js';
import { finalEvalLines, IntentTracker, parseIntentPlan, planBlock, stepChain, stripStepFields, withStepFields, LIGHT_STEP_FIELDS, IIntentStepEntry } from '../../../aiAgent/common/intentPlan.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { AgentCentralThinking, centralRequestParts, chatThinking, DEFAULT_AGENT_CENTRAL_THINKING, parseThinking, QUICK_NEEDS_TOOLS_LINE, quickSystemPrompt, THINKING_LABELS, THINKING_TOOLTIPS, thinkingSettings } from '../../common/agentCentralThinking.js';

/*
 * UI-196 (ANYAG-0943): the Thinking level of an Agent Central chat (Quick / Standard / Deep) decides the model's thinking
 * strength, the tools, the system prompt, the plan call and its gate, and the answer checks.
 */
suite('UI-196 Agent Central Thinking level', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the mapping of each level (Quick off, Standard the model default, Deep high)', () => {
		assert.deepStrictEqual(thinkingSettings('quick'), { level: 'quick', effort: 'off', tools: false, fullSystemPrompt: false, plan: 'none', answerChecks: false, languageRewrite: false });
		assert.deepStrictEqual(thinkingSettings('standard'), { level: 'standard', effort: 'default', tools: true, fullSystemPrompt: true, plan: 'light', answerChecks: true, languageRewrite: true });
		assert.deepStrictEqual(thinkingSettings('deep'), { level: 'deep', effort: 'high', tools: true, fullSystemPrompt: true, plan: 'full', answerChecks: true, languageRewrite: true });
		assert.strictEqual(DEFAULT_AGENT_CENTRAL_THINKING, 'standard');
		assert.deepStrictEqual(THINKING_LABELS, { quick: 'Quick', standard: 'Standard', deep: 'Deep' });
		assert.strictEqual(THINKING_TOOLTIPS.quick, 'Answer right away. Best for simple questions and chat.');
		assert.strictEqual(THINKING_TOOLTIPS.standard, 'Plan the answer and check it.');
		assert.strictEqual(THINKING_TOOLTIPS.deep, 'Work carefully: list what you asked, give a reason for every step, re-plan when stuck, and check the answer.');
	});

	test('Quick\'s thinking per provider: off where it can be turned off, the lowest setting where not, else nothing', () => {
		assert.deepStrictEqual(effortParamsFor('aliyun', 'qwen3.8-flash', 'off'), { support: 'yes', chat: { enable_thinking: false } });
		assert.deepStrictEqual(effortParamsFor('aliyun', 'qwen-max', 'off'), { support: 'yes' });
		assert.deepStrictEqual(effortParamsFor('anthropic', 'claude-sonnet-4-6', 'off'), { support: 'yes' });
		assert.deepStrictEqual(effortParamsFor('openai', 'gpt-5-mini', 'off'), { support: 'yes', chat: { reasoning_effort: 'low' }, responses: { effort: 'low' } });
		assert.deepStrictEqual(effortParamsFor('openai', 'gpt-4o', 'off'), { support: 'yes' });
		assert.deepStrictEqual(effortParamsFor('gemini', 'gemini-3-flash', 'off'), { support: 'yes', geminiThinkingConfig: { thinkingLevel: 'LOW' } });
		assert.deepStrictEqual(effortParamsFor('custom-openai', 'qwen3-coder', 'off'), { support: 'yes' });
		// Standard sends nothing (the model's default); the card's values are unchanged
		assert.deepStrictEqual(effortParamsFor('aliyun', 'qwen3.8-flash', 'default'), { support: 'yes' });
		assert.deepStrictEqual(effortParamsFor('aliyun', 'qwen3.8-flash', 'high'), { support: 'yes', chat: { enable_thinking: true, thinking_budget: 24576 } });
	});

	test('a saved level is read back; a chat without one gets the level chosen last, else Standard', () => {
		assert.strictEqual(parseThinking(' Deep '), 'deep');
		assert.strictEqual(parseThinking('think hard'), undefined);
		assert.strictEqual(parseThinking(3), undefined);
		assert.strictEqual(chatThinking('quick', 'deep'), 'quick');
		assert.strictEqual(chatThinking(undefined, 'deep'), 'deep');
		assert.strictEqual(chatThinking('bogus', undefined), 'standard');
	});

	test('the Quick system prompt: who answers, AnyAgent\'s assistant, the tools line, the language, and short', () => {
		const p = quickSystemPrompt('You are qwen-test via the key "K".', 'Answer in Chinese (the user\'s language).');
		assert.ok(p.startsWith('You are AnyAgent\'s assistant'));
		assert.ok(p.includes('You are qwen-test via the key "K".'));
		assert.ok(p.includes(QUICK_NEEDS_TOOLS_LINE));
		assert.ok(p.endsWith('Answer in Chinese (the user\'s language).'));
		assert.ok(p.length < 800, `short prompt (${p.length} chars)`);
	});

	const tool = (name: string): IAgentLoopTool => ({ name, description: name, inputSchema: { type: 'object', properties: { ticket_id: { type: 'string' } } } });
	const TOOLS = [tool('anyagent_get_ticket_data'), tool('anyagent_update_ticket')];
	const FULL = 'Agent Central first line.\n' + 'Rules. '.repeat(400);
	const partsAt = (level: AgentCentralThinking) => centralRequestParts(level, { fullSystemPrompt: FULL, identity: 'IDENTITY', languageRule: 'LANG', tools: TOOLS, request: 'Q', zh: false });

	test('request parts per level: Quick has no tools, no plan and the short prompt; Standard a light plan; Deep the full one', () => {
		const q = partsAt('quick');
		assert.deepStrictEqual([q.tools.length, q.intent, q.effort, q.answerChecks], [0, undefined, 'off', false]);
		assert.ok(!q.systemPrompt.includes('Rules.') && q.systemPrompt.includes('IDENTITY') && q.systemPrompt.includes('LANG'));
		const s = partsAt('standard');
		assert.deepStrictEqual([s.tools.length, s.intent, s.effort, s.answerChecks], [2, { request: 'Q', zh: false, light: true }, 'default', true]);
		assert.ok(s.systemPrompt.startsWith('Agent Central first line.\nIDENTITY\nRules.'));
		const d = partsAt('deep');
		assert.deepStrictEqual([d.tools.length, d.intent, d.effort, d.answerChecks], [2, { request: 'Q', zh: false }, 'high', true]);
		assert.ok(q.systemPrompt.length * 5 < d.systemPrompt.length);
	});

	// ----- the request the loop sends at each level (fake model, every request recorded) -----

	const own: IAgentLoopProvider = { providerId: 'custom-openai', model: 'qwen3-coder', apiKey: 'sk-test-secret-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
	const loopAt = async (level: AgentCentralThinking, replies: ScriptedReply[], plan: ScriptedReply = { text: '{"items":[{"title":"Read the ticket","done_when":"its title is known"}]}' }) => {
		const p = partsAt(level);
		const transport = new FakeLlmTransport(replies, { plan: () => plan, stepFields: 'as-is' });
		const ran: string[] = [];
		const req: IAgentLoopRequest = { provider: own, systemPrompt: p.systemPrompt, userMessage: 'Q', tools: p.tools, effort: p.effort, maxSteps: 30, ...(p.intent ? { intent: p.intent } : {}) };
		const result = await runAgentLoop(transport, req, { invokeTool: async c => { ran.push(c.name); return { text: '{"success":true,"data":{"title":"Reader"}}' }; } }, CancellationToken.None);
		return { transport, result, ran };
	};
	const sys = (r: IRecordedRequest) => String((r.body.messages as { role: string; content: string }[])[0].content);
	const toolProps = (r: IRecordedRequest, i = 0) => Object.keys(((r.body.tools as { function: { parameters: { properties: object } } }[])[i]).function.parameters.properties);
	const required = (r: IRecordedRequest, i = 0) => ((r.body.tools as { function: { parameters: { required?: string[] } } }[])[i]).function.parameters.required ?? [];

	test('Quick: one model request, no plan call, no tools, no thinking parameter on a custom endpoint, the short prompt', async () => {
		const { transport, result } = await loopAt('quick', [{ text: 'Hi! How can I help?' }]);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(transport.requests.length, 1);
		assert.strictEqual(transport.planRequests.length, 0);
		const r = transport.requests[0];
		assert.strictEqual(r.body.tools, undefined, 'no tool list');
		assert.strictEqual(r.body.reasoning_effort, undefined, 'a custom endpoint: nothing (it may not know the parameter)');
		assert.ok(sys(r).length < 800 && sys(r).includes(QUICK_NEEDS_TOOLS_LINE));
		assert.strictEqual(result.intent, undefined);
	});

	test('Standard, one item: the plan call, no gate (a call without a reason runs), only Reason / Expected fields, none required, no [eval]', async () => {
		const { transport, result, ran } = await loopAt('standard', [
			{ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'U1-0001' } }] },
			{ text: 'The title is Reader.' }
		]);
		assert.strictEqual(transport.planRequests.length, 1);
		assert.strictEqual(transport.requests.length, 2);
		assert.deepStrictEqual(ran, ['anyagent_get_ticket_data'], 'not sent back');
		const r = transport.requests[0];
		assert.ok(r.body.reasoning_effort === undefined && r.body.enable_thinking === undefined, 'Standard sends no thinking parameter (as before UI-196)');
		assert.deepStrictEqual(toolProps(r), ['ticket_id', ...LIGHT_STEP_FIELDS]);
		assert.deepStrictEqual(required(r), []);
		assert.ok(!JSON.stringify(r.body).includes('[eval]'));
		assert.strictEqual(result.intent?.light, true);
		assert.strictEqual(result.intent?.gate, undefined);
	});

	test('Standard, two items: the gate asks Reason and Expected only (never Check / Progress / Decision)', async () => {
		const two = { text: '{"items":[{"title":"Read A","done_when":"a"},{"title":"Read B","done_when":"b"}],"order":[1,2]}' };
		const call = (args: Record<string, unknown>): ScriptedReply => ({ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'U1-0001', ...args } }] });
		const { transport, ran } = await loopAt('standard', [
			call({}),
			call({ step_why: 'Read A', step_expect: 'its title' }),
			call({ plan_item: 2, step_why: 'Read B', step_expect: 'its title' }),
			{ text: 'A and B read.' }
		], two);
		assert.strictEqual(ran.length, 2, 'the call without a reason was sent back; the next turn without a check ran');
		assert.deepStrictEqual(required(transport.requests[0]), ['step_why', 'step_expect']);
		const back = JSON.stringify(transport.requests[1].body);
		assert.ok(back.includes('Not run: add step_why, step_expect'));
		assert.ok(!JSON.stringify(transport.requests[3].body).includes('last_result'));
	});

	test('Deep: the plan call, the 7-part gate (the 2nd turn needs the check), high thinking, the [eval] block asked', async () => {
		const call = (args: Record<string, unknown>): ScriptedReply => ({ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'U1-0001', step_why: 'Read', step_expect: 'title', ...args } }] });
		const { transport, ran } = await loopAt('deep', [
			call({}),
			call({}),
			call({ last_result: 'met: seen', last_progress: 'done: known', last_decision: 'continue: answer' }),
			{ text: 'Reader.\n[eval]\nitem 1: met: read; progress: done\nlast: met: seen; progress: done\ndone: yes: answered\nnext: done\n[/eval]' }
		]);
		assert.strictEqual(transport.planRequests.length, 1);
		assert.strictEqual(transport.requests[0].body.reasoning_effort, 'high');
		assert.ok(JSON.stringify(transport.requests[0].body).includes('[eval]'));
		assert.ok(toolProps(transport.requests[0]).includes('last_decision'));
		assert.ok(JSON.stringify(transport.requests[2].body).includes('Not run: add last_result, last_progress, last_decision'));
		assert.strictEqual(ran.length, 2);
	});

	test('light tracker and timeline: no gate with one item; the chain and the final evaluation are short', () => {
		const one = parseIntentPlan('{"items":[{"title":"Item","done_when":"d"}]}', 'Q').plan;
		const t = new IntentTracker(one, false, undefined, true);
		assert.deepStrictEqual(t.gate({}, 1), { run: true, auto: [] });
		t.onCall('anyagent_get_ticket_data', stripStepFields({ step_why: 'Read', step_expect: 'title' }).fields, 1, { ticket_id: 'U1-0001' });
		t.onResult(0, 'ok', false, '{"success":true}');
		t.onCall('anyagent_get_ticket_data', {}, 2, { ticket_id: 'U1-0002' });
		t.finish('done', true);
		const step = t.timeline.entries[0] as IIntentStepEntry;
		assert.deepStrictEqual(stepChain(t.timeline, step).map(l => l.part), ['why', 'expect', 'action', 'result']);
		assert.deepStrictEqual(finalEvalLines(t.timeline), []);
		assert.ok(t.fieldsReminder().endsWith('Fill plan_item/step_why/step_expect on every tool call.'));
		assert.ok(!planBlock(one, true).includes('[eval]') && planBlock(one).includes('[eval]'));
		const two = parseIntentPlan('{"items":[{"title":"A","done_when":"a"},{"title":"B","done_when":"b"}]}', 'Q').plan;
		const t2 = new IntentTracker(two, false, undefined, true);
		t2.onCall('anyagent_get_ticket_data', { why: 'w', expect: 'e' }, 1, {});
		assert.deepStrictEqual(t2.gate({ why: 'w', expect: 'e' }, 2), { run: true, auto: [] }, 'no check asked on the next turn');
		assert.deepStrictEqual(withStepFields({ type: 'object', properties: {} }, { fields: LIGHT_STEP_FIELDS, required: false }).added, [...LIGHT_STEP_FIELDS]);
	});

	test('the answer\'s summary line starts with the level, and the saved record keeps it', () => {
		let now = 1000;
		const p = new AgentCentralProgress(40, () => now);
		p.level = 'quick';
		p.handle({ kind: 'step_start', step: 1 });
		now = 3000;
		p.finish('done');
		assert.strictEqual(p.summary(), 'Quick · 1 step · 0 tool calls · 2 s · 0 tokens');
		const back = AgentCentralProgress.fromRecord(JSON.parse(JSON.stringify(p.toRecord())));
		assert.strictEqual(back?.summary(), 'Quick · 1 step · 0 tool calls · 2 s · 0 tokens');
		assert.strictEqual(p.toWeb().summary, 'Quick · 1 step · 0 tool calls · 2 s · 0 tokens');
		const old = AgentCentralProgress.fromRecord({ s: 1, d: 1000, n: 1, t: 0, k: 0 });
		assert.strictEqual(old?.summary(), '1 step · 0 tool calls · 1 s · 0 tokens', 'an answer from before UI-196 has no level');
	});

	test('AnyAgent Web: chat.send may carry the level (quick / standard / deep); anything else is refused', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { text: 'hi', thinking: 'Quick' }), { kind: 'chatSend', text: 'hi', sessionId: undefined, thinking: 'quick' });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { text: 'hi' }), { kind: 'chatSend', text: 'hi', sessionId: undefined });
		assert.strictEqual(planAnyAgentWebRequest('chat.send', { text: 'hi', thinking: 'max' }).kind, 'error');
	});
});
