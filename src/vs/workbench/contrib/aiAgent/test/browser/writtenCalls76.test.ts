/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { IJobHost } from '../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../browser/orchestration/oneAi.js';
import { AgentLoopEvent, IAgentLoopCallbacks, IAgentLoopProvider, IAgentLoopRequest } from '../../common/agentLoop.js';
import { WRITTEN_CALL_LAST, WRITTEN_CALL_NOTICE } from '../../common/writtenCalls.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';
import { act, EngineBench, IScript, planOf, proof, say, write } from './orchestration/engineBench.js';

const WRITTEN = '\n<function=write_file>\n<parameter=path>\na.txt\n</parameter>\n<parameter=content>\nred\n</parameter>\n</function>\n</tool_call>';

suite('AI-76 a tool call that came as text, in a run', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const chat: IAgentLoopProvider = { providerId: 'custom-openai', model: 'gpu-llm', apiKey: 'sk-test-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
	const tools = [{ name: 'write_file', description: 'write', inputSchema: { type: 'object', properties: {} } }];
	const call: ScriptedReply = { tools: [{ name: 'write_file', args: { path: 'a.txt' } }] };
	const run = async (replies: ScriptedReply[], provider = chat, over: Partial<IAgentLoopRequest> = {}, more: Partial<IAgentLoopCallbacks> = {}) => {
		const transport = new FakeLlmTransport(replies);
		const events: AgentLoopEvent[] = [];
		const ran: string[] = [];
		const result = await runAgentLoop(transport, { provider, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default', maxSteps: 10, ...over }, {
			invokeTool: async c => { ran.push(c.name); return { text: 'ok' }; }, onEvent: e => events.push(e), ...more
		}, CancellationToken.None);
		return { result, events, ran, sent: transport.requests.map(r => JSON.stringify(r.body)) };
	};
	const ASKED = 'Make the call again as a real tool call';

	test('it is no answer: nothing of it is run, the model is told, and then it makes the call', async () => {
		const providers: IAgentLoopProvider[] = [chat, ...(['anthropic', 'gemini'] as const).map(providerId => ({ providerId, model: providerId === 'gemini' ? 'gemini-3-pro' : 'claude-sonnet-5-6', apiKey: 'sk-test-1234567890' }))];
		for (const provider of providers) {
			const { result, ran, sent, events } = await run([{ text: WRITTEN }, call, { text: 'It is red.' }], provider);
			assert.deepStrictEqual([result.finalText, result.stopReason, result.notices, ran, result.toolCalls], ['It is red.', 'done', [WRITTEN_CALL_NOTICE], ['write_file'], 1], provider.providerId);
			assert.ok(sent[1].includes(ASKED) && sent[1].includes('(<function=write_file> <parameter=)'), sent[1]);
			assert.deepStrictEqual(events.flatMap(e => e.kind === 'reply_dropped' ? [e.because] : []), [WRITTEN_CALL_NOTICE]);
		}
	});

	test('three times in a row: the run failed, with a plain sentence and what the AI wrote', async () => {
		let asked = 0;
		const { result, ran, sent, events } = await run([{ text: `Now the file. ${chat.apiKey}${WRITTEN}` }, { text: WRITTEN }, { text: `Now the file. ${chat.apiKey}${WRITTEN}` }, { text: 'Nobody asks for this one.' }], chat, {}, { onAnswer: async () => { asked++; return undefined; } });
		assert.deepStrictEqual([result.stopReason, result.finalText, ran, sent.length, asked], ['error', '', [], 3, 0]);
		assert.match(result.error!, /^The AI wrote its tool calls as text 3 times in a row instead of making them\.[^]*\n\nOriginal error: the last reply of the AI was\n```\nNow the file\. [^s]+\n<function=write_file>[^]*<\/tool_call>\n```$/);
		assert.deepStrictEqual(events.flatMap(e => e.kind === 'reply_dropped' ? [e.because] : []), [WRITTEN_CALL_NOTICE, WRITTEN_CALL_NOTICE, WRITTEN_CALL_LAST]);
	});

	test('a real call in between begins the count anew', async () => {
		const written = { text: WRITTEN };
		const { result, ran, sent } = await run([written, written, call, written, written, { text: 'It is red.' }]);
		assert.deepStrictEqual([result.stopReason, result.finalText, ran.length, sent.length], ['done', 'It is red.', 1, 6]);
	});

	test('a reply with a real call is taken as it is, and so is an answer that shows the markup in code', async () => {
		const both = await run([{ text: WRITTEN, tools: [{ name: 'write_file', args: { path: 'a.txt' } }] }, { text: 'It is red.' }]);
		assert.deepStrictEqual([both.result.finalText, both.result.notices, both.ran, both.sent.length], ['It is red.', [], ['write_file'], 2]);
		const shown = `The reply was:\n\n\`\`\`${WRITTEN}\n\`\`\``;
		const { result, sent } = await run([{ text: shown }]);
		assert.deepStrictEqual([result.finalText, result.stopReason, sent.length], [shown, 'done', 1]);
	});

	test('without tools it is asked for its answer', async () => {
		const { result, sent } = await run([{ text: WRITTEN }, { text: 'It is red.' }], chat, { tools: [] });
		assert.deepStrictEqual([result.finalText, sent[1].includes('There are no tools now'), sent[1].includes(ASKED)], ['It is red.', true, false]);
	});

	test('a run whose tools are off, for it only repeated itself, still ends as one that asks for tools', async () => {
		const { result, sent } = await run([call, call, { text: WRITTEN }, { text: WRITTEN }, { text: WRITTEN }, { text: 'Nobody asks for this one.' }], chat, {}, { noProgress: { once: true, repeated: () => ['write_file'], restart: () => { } } });
		assert.deepStrictEqual([result.stopReason, result.stalled, result.endedAskingTools, result.finalText, sent.length], ['done', true, true, '', 5]);
	});

	const thought = (before: string): ScriptedReply => ({ thinking: `${before}<tool_call>${WRITTEN}` });

	test('AI-97: a reply that says nothing has its call in its thoughts: it is asked for the call again, however often that comes in a run', async () => {
		const { result, ran, sent } = await run([thought('Now the file.'), call, thought('It is blue still.'), call, thought('Once more.'), call, { text: 'It is red.' }]);
		assert.deepStrictEqual([result.finalText, result.stopReason, result.emptyAnswer, result.notices, ran.length, sent.length], ['It is red.', 'done', undefined, [WRITTEN_CALL_NOTICE], 3, 7]);
		assert.ok(sent[1].includes('the markup of a tool call in its thoughts (<tool_call> <function=)') && sent[1].includes('End your thoughts, then make the call again as a real tool call'), sent[1]);
		const { result: failed, sent: asked } = await run([call, thought('a'), thought('b'), thought('The last one.'), { text: 'Nobody asks for this one.' }]);
		assert.deepStrictEqual([failed.stopReason, asked.length], ['error', 4]);
		assert.match(failed.error!, /^The AI wrote its tool calls as text 3 times in a row[^]*was\n```\nThe last one\.<tool_call>\n<function=write_file>/);
	});

	test('AI-97: what stands in the thoughts counts only when the reply says nothing, and only for that reply', async () => {
		const answer = await run([{ ...thought('How do I say it?'), text: 'It is red.' }]);
		assert.deepStrictEqual([answer.result.finalText, answer.result.notices, answer.sent.length], ['It is red.', [], 1]);
		const both = await run([{ ...thought('Now the file.'), ...call }, { text: '' }, { text: 'It is red.' }]);
		assert.deepStrictEqual([both.result.finalText, both.result.notices, both.ran.length, both.sent[2].includes('You stopped without giving an answer')], ['It is red.', [], 1, true]);
	});

	test('its reply does nothing, so it takes no step from a run that has few: twice, then the steps count', async () => {
		const written = { text: WRITTEN };
		const one = await run([written, written, { text: 'It is red.' }], chat, { maxSteps: 1 });
		assert.deepStrictEqual([one.result.finalText, one.result.stopReason, one.sent.length], ['It is red.', 'done', 3]);
		const { result, events } = await run([written, call, written, call, written, { text: 'Nobody asks for this one.' }], chat, { maxSteps: 3 });
		assert.deepStrictEqual([result.stopReason, result.finalText, result.steps], ['max_steps', '', 5]);
		// (it was not asked again this time, so nobody says so)
		assert.deepStrictEqual(events.flatMap(e => e.kind === 'reply_dropped' ? [e.because] : []), [WRITTEN_CALL_NOTICE, WRITTEN_CALL_NOTICE, WRITTEN_CALL_LAST]);
	});

	test('a used-up token limit ends the run before it is asked again', async () => {
		const usage = { input: 30_000, output: 10_000 };
		const { result, sent } = await run([{ ...call, usage }, { text: WRITTEN, usage }, { text: 'Nobody asks for this one.' }], chat, { maxTotalTokens: 60_000 });
		assert.deepStrictEqual([result.stopReason, result.finalText, sent.length], ['token_budget', '', 2]);
	});

	test('stopped while it writes one: that is no answer either', async () => {
		const stop = new CancellationTokenSource();
		const events: AgentLoopEvent[] = [];
		const result = await runAgentLoop(new FakeLlmTransport([{ text: WRITTEN }]), { provider: chat, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default', maxSteps: 10 }, {
			invokeTool: async () => ({ text: 'ok' }), onEvent: e => { events.push(e); if (e.kind === 'text_delta') { stop.cancel(); } }
		}, stop.token);
		stop.dispose();
		assert.ok(events.some(e => e.kind === 'text_delta'));
		assert.deepStrictEqual([result.stopReason, result.finalText], ['cancelled', '']);
	});

	suite('in a whole job', () => {
		const bench = (script: IScript, over: Partial<IJobHost> = {}) => disposables.add(new EngineBench({ 'a.txt': 'blue' }, script, over));

		test('One AI: work that never began is not done, and nobody looks at it', async () => {
			const b = bench({ work: { T1: [say(WRITTEN), say(WRITTEN), say(WRITTEN)] } });
			const r = await b.run(runOneAi);
			assert.deepStrictEqual([r.stopReason, b.count('look'), b.story('end', 'report', 'got'), b.files.get('a.txt')], ['error', 0, ['end error'], 'blue']);
			assert.match(r.error!, /^The AI wrote its tool calls as text 3 times/);
		});

		test('One AI: asked again it does the work', async () => {
			const b = bench({ work: { T1: [say(WRITTEN), act(write('a.txt', 'red')), say('It is red now.')] } });
			const r = await b.run(runOneAi);
			assert.deepStrictEqual([r.stopReason, r.finalText, b.files.get('a.txt'), b.count('look')], ['done', 'It is red now.', 'red', 1]);
			assert.ok(b.readBy('T1', 1).includes(ASKED));
		});

		test('One AI: the one who looks writes its call as text once', async () => {
			const b = bench({ look: (_user, n) => n ? { right: [{ case: '1.1', seen: 'a.txt says: red' }] } : WRITTEN, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
			const r = await b.run(runOneAi);
			assert.deepStrictEqual([r.stopReason, r.finalText, b.count('look')], ['done', 'It is red now.', 2]);
		});

		const SAID = 'The AI wrote its tool calls as text 3 times in a row instead of making them. None of them was run.';

		test('One AI: the one who looks does it three times: the answer says why nobody looked, without what he wrote', async () => {
			const b = bench({ look: () => WRITTEN, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
			const r = await b.run(runOneAi);
			assert.deepStrictEqual([b.count('look'), r.finalText.startsWith('It is red now.'), r.finalText.includes(SAID), /<function=|Original error/.test(r.finalText)], [3, true, true, false], r.finalText);
		});

		test('One AI: a last tag too many does not take away what the one who looks found', async () => {
			const b = bench({
				look: (_user, n) => n ? { right: [{ case: '1.1', seen: 'a.txt says: red' }] } : '{"wrong":[{"case":"1.1","what":"a.txt says blue2","seen":"blue2","proof":"has a.txt red"}]}\n</tool_call>',
				work: { T1: [act(write('a.txt', 'blue2')), say('It is red now.'), act(write('a.txt', 'red')), say('Now it is red.')] }
			});
			await b.run(runOneAi);
			assert.strictEqual(b.files.get('a.txt'), 'red');
		});

		test('a step limit of the user counts such a reply like any other', async () => {
			const b = bench({ work: { T1: [say(WRITTEN), act(write('a.txt', 'red')), say('Nobody asks for this one.')] } }, { limits: { maxSteps: 2 } });
			const r = await b.run(runOneAi);
			assert.deepStrictEqual([r.stopReason, b.count('T1'), b.files.get('a.txt')], ['max_steps', 2, 'red']);
			const last = bench({ work: { T1: [act(write('a.txt', 'red')), say(WRITTEN), say('Nobody asks for this one.')] } }, { limits: { maxSteps: 2 } });
			const end = await last.run(runOneAi);
			assert.deepStrictEqual([end.stopReason, last.count('T1'), /<function=/.test(end.finalText)], ['max_steps', 2, false]);
		});

		test('Thorough: everything is accepted, and only the last words come as calls: it is done', async () => {
			const step = (title: string, fulfils: readonly number[]) => ({ title, why: 'It is needed', fulfils, expected: [], files: ['a.txt'], gives: [] });
			const byLine = (user: string) => ({ cases: [...(/Expected:\n((?:- .*\n?)+)/.exec(user)?.[1] ?? '').matchAll(/- (a\.txt says (\w+))/g)].map(m => proof(m[1], `has a.txt ${m[2]}`)) });
			const both = () => planOf([{ title: 'Paint', done_when: ['a.txt says red', 'a.txt says big'], changes: ['a.txt'], size: 'large' }]);
			const b = bench({ planner: both, cases: byLine, work: { T1: [act({ name: 'submit_plan', args: { steps: [step('Red', [1]), step('Big', [2])], differs: '' } }), act(write('a.txt', 'red')), say('It is red.'), act(write('a.txt', 'red big')), say('It is big.'), say(WRITTEN), say(WRITTEN), say(WRITTEN)] } });
			const r = await b.run();
			assert.deepStrictEqual([r.stopReason, b.store.job.end?.state, b.count('T1'), /<function=|Not finished/.test(r.finalText)], ['done', 'done', 8, false], r.finalText);
			assert.ok(b.story('note').some(n => n.includes(SAID)), b.story('note').join());
		});

		const plan = planOf([{ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }]);

		test('Thorough: the plan never comes: the request is one task, and the work is done', async () => {
			const b = bench({ planner: () => WRITTEN, cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
			const r = await b.run();
			assert.deepStrictEqual([r.stopReason, b.count('planner'), b.files.get('a.txt'), /<function=/.test(r.finalText)], ['done', 3, 'red', false]);
			assert.ok(b.story('note').some(n => n.includes(SAID)), b.story('note').join());
		});

		test('Thorough: a role that has one turn only is asked again as well', async () => {
			const b = bench({ planner: (_u, n) => n > 1 ? plan : WRITTEN, cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
			const r = await b.run();
			assert.deepStrictEqual([r.stopReason, b.count('planner'), b.files.get('a.txt')], ['done', 3, 'red']);
		});
	});
});
