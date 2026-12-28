/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { AgentEffort, AgentLoopEvent, IAgentLoopProvider, IAgentLoopRequest } from '../../common/agentLoop.js';
import { AGENT_NOTES_SYSTEM_PROMPT, AGENT_WRAP_UP, aliyunExplicitCacheModel, isOlderResultStub, OLDER_OUTPUT_TRIMMED, renderTranscript, stubOlderToolResults, tokensTowardLimit, wrapUpDue } from '../../common/agentLongRun.js';
import { IShrinkableText } from '../../common/toolResultFit.js';
import { buildAiAgentTicketValue, effectiveAiAgentConfig, explainAiAgentError, IAiAgentConfig, pickAiAgentConfig, pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { pickAiAgentProgress, WHAT_WAS_DONE_TITLE, whatWasDone } from '../../common/aiAgentProgress.js';
import { formatAiAgentLog } from '../../common/aiAgentOutput.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { GOAL_NOT_REACHED_TOOL, IAiAgentCardRunInput, runAiAgentCard, WRAPPED_UP_NOT_REACHED_NOTICE, WRAPPED_UP_NOTICE } from '../../browser/aiAgentCardRunner.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-191 (ANYAG-0842): long runs of the agent loop: older tool results become stubs in batches, a long conversation
 * is folded into notes, cached input counts one fifth toward the token limit (and is reported), close to a limit the
 * model is told to finish, and a stopped card run saves its progress for Continue (and shows what was done).
 */
suite('CI-191 long agent runs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = 'sk-test-secret-key-191-abcdef';
	const openai: IAgentLoopProvider = { providerId: 'custom-openai', model: 'fake-model', apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' };
	const tools = [{ name: 'anyagent_read_file', description: 'read', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }];
	const req = (over: Partial<IAgentLoopRequest> = {}): IAgentLoopRequest => ({ provider: openai, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default' as AgentEffort, maxSteps: 30, ...over });
	const readCall = (n: number): ScriptedReply => ({ tools: [{ name: 'anyagent_read_file', args: { path: `src/file${n}.ts` }, id: `call_${n}` }], usage: { input: 1000, output: 10 } });
	const longText = (n: number) => `content of file ${n}\n${'x'.repeat(3000)}\nEND-${n}`;

	// ---------------------------------------------------------------------------------------------------------
	// stubs
	// ---------------------------------------------------------------------------------------------------------

	function parts(n: number): { list: IShrinkableText[]; texts: string[] } {
		const texts = Array.from({ length: n }, (_, i) => longText(i));
		const list: IShrinkableText[] = texts.map((_, i) => ({ kind: 'tool_result', label: `anyagent_read_file {"path":"src/file${i}.ts"}`, get: () => texts[i], set: t => { texts[i] = t; } }));
		return { list, texts };
	}

	test('older tool results become stubs only in batches; the newest stay full', () => {
		const o = { keepRecent: 3, batch: 3, headLines: 2, headChars: 200 };
		const few = parts(5);
		assert.strictEqual(stubOlderToolResults(few.list, o), 0, '2 due results are fewer than the batch: nothing changes (the request start stays the same)');
		const many = parts(6);
		assert.strictEqual(stubOlderToolResults(many.list, o), 3);
		assert.ok(isOlderResultStub(many.texts[0]));
		assert.match(many.texts[0], /anyagent_read_file \{"path":"src\/file0\.ts"\}/);
		assert.match(many.texts[0], /content of file 0/);
		assert.ok(many.texts[0].includes(OLDER_OUTPUT_TRIMMED));
		assert.ok(!many.texts[0].includes('END-0'));
		assert.ok(many.texts.slice(3).every(t => t.includes('END-')), 'the newest 3 are unchanged');
		assert.strictEqual(stubOlderToolResults(many.list, o), 0, 'a stub is never stubbed again');
	});

	test('engine: with longRun stubs the requests stay small and older results are stubs with tool and arguments', async () => {
		const replies: ScriptedReply[] = [...Array.from({ length: 14 }, (_, i) => readCall(i)), { text: 'done' }];
		const transport = new FakeLlmTransport(replies);
		let n = 0;
		const result = await runAgentLoop(transport, req({ longRun: { stubs: { keepRecent: 4, batch: 4, headLines: 2, headChars: 200 } } }), { invokeTool: async () => ({ text: longText(n++) }) }, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'done');
		const last = transport.requests[transport.requests.length - 1].body.messages as { role: string; content: string }[];
		const toolMsgs = last.filter(m => m.role === 'tool').map(m => m.content);
		assert.strictEqual(toolMsgs.length, 14);
		assert.ok(toolMsgs.slice(-4).every(t => !isOlderResultStub(t)), 'the newest 4 are full');
		assert.ok(toolMsgs.slice(0, 8).every(t => isOlderResultStub(t) && /anyagent_read_file \{"path":"src\/file\d+\.ts"\}/.test(t)));
		// without stubs the last request would carry all 14 results in full
		assert.ok(JSON.stringify(last).length < 14 * 3000);
	});

	test('engine: below minRequestChars nothing is stubbed (a small conversation stays whole, so files are not read again)', async () => {
		const transport = new FakeLlmTransport([...Array.from({ length: 14 }, (_, i) => readCall(i)), { text: 'done' }]);
		let n = 0;
		await runAgentLoop(transport, req({ longRun: { stubs: { keepRecent: 4, batch: 4, headLines: 2, headChars: 200, minRequestChars: 200000 } } }), { invokeTool: async () => ({ text: longText(n++) }) }, CancellationToken.None);
		const last = transport.requests[transport.requests.length - 1].body.messages as { role: string; content: string }[];
		assert.ok(last.filter(m => m.role === 'tool').every(m => !isOlderResultStub(m.content)));
	});

	// ---------------------------------------------------------------------------------------------------------
	// notes (fold)
	// ---------------------------------------------------------------------------------------------------------

	test('engine: a long conversation is folded into notes with one model call, then the run goes on from task + notes', async () => {
		const transport = new FakeLlmTransport((r, i) => {
			const sys = (r.body.messages as { content: string }[])[0].content;
			if (sys === AGENT_NOTES_SYSTEM_PROMPT) {
				return { text: 'NOTES: files 0-5 read; found X in file3.', usage: { input: 500, output: 50 } };
			}
			return i < 9 ? readCall(i) : { text: 'final' };
		});
		let n = 0;
		const events: AgentLoopEvent[] = [];
		const result = await runAgentLoop(transport, req({ longRun: { foldAtChars: 12000 } }), { invokeTool: async () => ({ text: longText(n++) }), onEvent: e => events.push(e) }, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'done');
		assert.ok((result.folds ?? 0) >= 1);
		const notesReq = transport.requests.find(r => (r.body.messages as { content: string }[])[0].content === AGENT_NOTES_SYSTEM_PROMPT)!;
		assert.ok(notesReq, 'one notes call');
		assert.strictEqual(notesReq.body.tools, undefined, 'the notes call has no tools');
		assert.match(String((notesReq.body.messages as { content: string }[])[1].content), /=== THE AGENT'S TASK ===\nGOAL/);
		const after = transport.requests[transport.requests.indexOf(notesReq) + 1].body.messages as { role: string; content: string }[];
		assert.strictEqual(after[1].role, 'user');
		assert.match(after[1].content, /^GOAL\n\n=== YOUR NOTES FROM YOUR EARLIER STEPS ===/);
		assert.match(after[1].content, /NOTES: files 0-5 read/);
		assert.match(after[1].content, /=== YOUR MOST RECENT STEPS ===/);
		assert.ok(events.some(e => e.kind === 'notice' && /summarized into notes/.test(e.text)));
		// the notes call counts toward the usage
		assert.ok(result.usage.input >= 500);
	});

	test('AI-81: Claude refuses to write the notes: it is asked less and less often, and what it cost counts', async () => {
		let n = 0;
		let asked = 0;
		const transport = new FakeLlmTransport(r => {
			if (JSON.stringify(r.body.system).includes(JSON.stringify(AGENT_NOTES_SYSTEM_PROMPT).slice(1, 60))) {
				asked++;
				return { text: 'The', refused: null, usage: { input: 60000, output: 900 } };
			}
			return n < 60 ? { ...readCall(n), usage: { input: 100, output: 10 } } : { text: 'final', usage: { input: 100, output: 10 } };
		});
		const result = await runAgentLoop(transport, req({ provider: { providerId: 'anthropic', model: 'claude-opus-4-8', apiKey: KEY }, maxSteps: 100, longRun: { foldAtChars: 12000 } }), { invokeTool: async () => ({ text: longText(n++) }) }, CancellationToken.None);
		assert.deepStrictEqual([result.stopReason, asked, result.usage], ['done', 3, { input: 186100, output: 3310 }]);
		assert.ok(result.notices.some(t => /Could not summarize the earlier steps[^]*refused to answer this request/.test(t)), result.notices.join('\n'));
	});

	// ---------------------------------------------------------------------------------------------------------
	// wrap-up
	// ---------------------------------------------------------------------------------------------------------

	test('wrapUpDue: 85% of a limit, or the reserved steps would not fit', () => {
		const base = { steps: 1, maxSteps: 100, tokens: 0, lastStepTokens: 0, elapsedMs: 0, avgStepMs: 0 };
		assert.strictEqual(wrapUpDue({ ...base, steps: 84 }), undefined);
		assert.strictEqual(wrapUpDue({ ...base, steps: 85 }), 'steps');
		assert.strictEqual(wrapUpDue({ ...base, steps: 7, maxSteps: 10 }), 'steps', 'small limits: at max - 3');
		assert.strictEqual(wrapUpDue({ ...base, steps: 6, maxSteps: 10 }), undefined);
		assert.strictEqual(wrapUpDue({ ...base, tokens: 84000, maxTokens: 100000, lastStepTokens: 1000 }), undefined);
		assert.strictEqual(wrapUpDue({ ...base, tokens: 85000, maxTokens: 100000, lastStepTokens: 1000 }), 'tokens');
		assert.strictEqual(wrapUpDue({ ...base, tokens: 50000, maxTokens: 100000, lastStepTokens: 20000 }), 'tokens', '3 more steps of 20k would pass the limit');
		assert.strictEqual(wrapUpDue({ ...base, elapsedMs: 86000, timeLimitMs: 100000, avgStepMs: 1000 }), 'time');
		assert.strictEqual(AGENT_WRAP_UP.fraction, 0.85);
	});

	test('engine: close to the step limit the model is told once to deliver what it has; the run records it', async () => {
		const transport = new FakeLlmTransport(() => readCall(0));
		const result = await runAgentLoop(transport, req({ maxSteps: 10, longRun: { wrapUp: AGENT_WRAP_UP } }), { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'max_steps');
		assert.strictEqual(result.wrappedUp, 'steps');
		const wrapIdx = transport.requests.findIndex(r => (r.body.messages as { content: string }[]).some(m => /You are close to your step limit \(3 steps left\)/.test(String(m.content))));
		assert.strictEqual(wrapIdx, 7, 'sent before step 8 of 10');
		const count = (transport.requests[9].body.messages as { content: string }[]).filter(m => /You are close to your/.test(String(m.content))).length;
		assert.strictEqual(count, 1, 'only once');
		assert.ok(result.notices.some(n => /close to its step limit/.test(n)));
		assert.ok(result.progress, 'a long run that stopped leaves its progress');
		assert.ok(result.progress.recent.includes('Result of anyagent_read_file') && !result.progress.recent.includes('You are close to your'), 'a later run has a limit of its own');
	});

	test('engine: close to the token limit the wrap-up message is sent before the limit is reached', async () => {
		const transport = new FakeLlmTransport(() => ({ tools: [{ name: 'anyagent_read_file', args: { path: 'a' } }], usage: { input: 10000, output: 100 } }));
		const result = await runAgentLoop(transport, req({ maxTotalTokens: 100000, longRun: { wrapUp: AGENT_WRAP_UP } }), { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'token_budget');
		assert.strictEqual(result.wrappedUp, 'tokens');
		const first = transport.requests.findIndex(r => (r.body.messages as { content: string }[]).some(m => /You are close to your token limit/.test(String(m.content))));
		assert.ok(first > 0 && first < transport.requests.length, `wrap-up at request ${first} of ${transport.requests.length}`);
	});

	// ---------------------------------------------------------------------------------------------------------
	// cached tokens
	// ---------------------------------------------------------------------------------------------------------

	test('tokensTowardLimit: cached input counts one fifth', () => {
		assert.strictEqual(tokensTowardLimit({ input: 10000, output: 100 }), 10100);
		assert.strictEqual(tokensTowardLimit({ input: 10000, output: 100, cached: 9000 }), 1000 + 1800 + 100);
		assert.strictEqual(tokensTowardLimit({ input: 10, output: 0, cached: 50 }), 2, 'cached is never more than input');
	});

	test('engine: cached tokens are reported (OpenAI protocol) and count one fifth toward the token limit', async () => {
		const step: ScriptedReply = { tools: [{ name: 'anyagent_read_file', args: { path: 'a' } }], usage: { input: 10000, output: 100, cached: 9000 } };
		const transport = new FakeLlmTransport(() => step);
		const result = await runAgentLoop(transport, req({ maxTotalTokens: 10000 }), { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'token_budget');
		assert.strictEqual(result.steps, 4, '2900 per step toward the limit: 4 steps (without the cache it would stop after 1)');
		assert.deepStrictEqual(result.usage, { input: 40000, output: 400, cached: 36000 });
		assert.deepStrictEqual(transport.requests[0].body.stream_options, { include_usage: true }, 'the usage is asked for in the stream');
	});

	test('Anthropic: cache reads are added to the input and reported as cached; cache breakpoints are sent', async () => {
		const transport = new FakeLlmTransport([{ tools: [{ name: 'anyagent_read_file', args: { path: 'a' } }], usage: { input: 5000, output: 10, cached: 4000 } }, { text: 'ok', usage: { input: 6000, output: 10, cached: 5000 } }]);
		const result = await runAgentLoop(transport, req({ provider: { providerId: 'anthropic', model: 'claude-sonnet-4-5', apiKey: KEY } }), { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		assert.deepStrictEqual(result.usage, { input: 11000, output: 20, cached: 9000 });
		const body = transport.requests[1].body as { system: { cache_control?: object }[]; messages: { role: string; content: string | { cache_control?: object }[] }[] };
		assert.deepStrictEqual(body.system[0].cache_control, { type: 'ephemeral' });
		const lastMsg = body.messages[body.messages.length - 1];
		assert.ok(Array.isArray(lastMsg.content) && lastMsg.content[lastMsg.content.length - 1].cache_control);
		const firstUser = body.messages[0].content;
		assert.ok(Array.isArray(firstUser) && firstUser[0].cache_control, 'the end of the previous request keeps its breakpoint');
	});

	test('Alibaba Cloud: explicit cache markers for models that take them (system, previous end, newest), none for others', async () => {
		assert.ok(aliyunExplicitCacheModel('qwen3.8-max'));
		assert.ok(aliyunExplicitCacheModel('qwen4-max'));
		assert.ok(aliyunExplicitCacheModel('qwen3.7-max-2026-05-20'));
		assert.ok(aliyunExplicitCacheModel('qwen3.8-max-0902'));
		assert.ok(!aliyunExplicitCacheModel('qwen-max'), 'qwen-max has only the implicit cache');
		assert.ok(!aliyunExplicitCacheModel('deepseek-v4.1-flash'));
		const aliyun = (model: string): IAgentLoopProvider => ({ providerId: 'aliyun', model, apiKey: KEY, baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' });
		const replies: ScriptedReply[] = [{ tools: [{ name: 'anyagent_read_file', args: { path: 'a' } }] }, { tools: [{ name: 'anyagent_read_file', args: { path: 'b' } }] }, { text: 'ok' }];
		const t1 = new FakeLlmTransport(replies);
		await runAgentLoop(t1, req({ provider: aliyun('qwen3.8-max') }), { invokeTool: async () => ({ text: 'result text' }) }, CancellationToken.None);
		const msgs = t1.requests[2].body.messages as { role: string; content: string | { type: string; text: string; cache_control?: object }[] }[];
		const marked = msgs.map((m, i) => Array.isArray(m.content) && m.content.some(c => c.cache_control) ? i : -1).filter(i => i >= 0);
		assert.deepStrictEqual(marked, [0, 3, msgs.length - 1], 'system, end of the previous request (tool result), newest');
		assert.strictEqual((msgs[0].content as { text: string }[])[0].text, 'SYS');
		const t2 = new FakeLlmTransport(replies);
		await runAgentLoop(t2, req({ provider: aliyun('qwen-max') }), { invokeTool: async () => ({ text: 'result text' }) }, CancellationToken.None);
		assert.ok((t2.requests[2].body.messages as { content: unknown }[]).every(m => typeof m.content === 'string'));
	});

	test('a provider that refuses stream_options gets the request again without it', async () => {
		const transport = new FakeLlmTransport((r, i) => i === 0 ? { status: 400, error: 'Unrecognized request argument supplied: stream_options' } : { text: 'ok', usage: { input: 10, output: 2 } });
		const result = await runAgentLoop(transport, req(), { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(transport.requests[1].body.stream_options, undefined);
	});

	test('without usage from the provider the estimate is the request as sent (not all text ever sent)', async () => {
		const transport = new FakeLlmTransport([...Array.from({ length: 12 }, (_, i) => ({ tools: [{ name: 'anyagent_read_file', args: { path: `f${i}` } }] })), { text: 'done' }]);
		let n = 0;
		const result = await runAgentLoop(transport, req({ longRun: { stubs: { keepRecent: 2, batch: 2, headLines: 1, headChars: 100 } } }), { invokeTool: async () => ({ text: longText(n++) }) }, CancellationToken.None);
		assert.strictEqual(result.usage.estimated, true);
		const lastSent = JSON.stringify(transport.requests[12].body).length;
		assert.ok(result.usage.input < 13 * lastSent / 4 + 1000, `estimate ${result.usage.input} stays near the requests' real size`);
	});

	// ---------------------------------------------------------------------------------------------------------
	// card: what was done, progress save / restore (Continue)
	// ---------------------------------------------------------------------------------------------------------

	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }];
	const credentials = {
		getCredentials: async () => creds,
		getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-model', credentialId: 'c-fake' }),
		getApiKey: async () => KEY
	} as unknown as IAgentCredentialService;
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: {} } });

	let cardReads = 0;
	async function runCard(config: IAiAgentConfig, replies: ScriptedReply[] | ((r: unknown, i: number) => ScriptedReply), over: Partial<IAiAgentCardRunInput> = {}) {
		const transport = new FakeLlmTransport(replies as ScriptedReply[]);
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials,
			transport,
			tools: {
				getTool: id => id === 'anyagent_get_ticket_data' ? toolData(id) : undefined,
				// UI-187: each read brings something new (the same result again and again now ends the reading as a loop)
				invokeTool: async (): Promise<IToolResult> => ({ content: [{ kind: 'text', value: `{"ticket":"ANYAG-0001","read":${++cardReads},"note":"uses ${KEY}"}` }] })
			},
			resolveTicketFolder: async () => '/ws/ANYAG-0001'
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', agentTools: ['tickets.read'], ...config }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/ANYAG-0001#agent-${Math.random()}`,
			ticket: { id: 'ANYAG-0001', title: 'T', path: '/ANYAG-0001', folder: '/ws/ANYAG-0001' },
			workspace: { folder: '/ws', code: 'ANYAG' },
			goal: 'Investigate and write notes.',
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None,
			...over
		});
		return { record, transport };
	}

	test('card: a run stopped at the token limit keeps the partial answer + what was done, saves progress; Continue resumes it', async () => {
		const call: ScriptedReply = { text: 'Looking at the ticket.', tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'ANYAG-0001' } }], usage: { input: 4000, output: 100 } };
		const first = await runCard({ agentMaxTokens: 10000 }, () => call);
		const rec = first.record;
		assert.strictEqual(rec.stopReason, 'token_budget');
		assert.match(String(rec.output), /Looking at the ticket\./);
		assert.ok(String(rec.output).includes(WHAT_WAS_DONE_TITLE));
		assert.match(rec.whatWasDone ?? '', /^1\. Other tools: anyagent_get_ticket_data x\d/);
		const { sentence, original } = explainAiAgentError(rec.stopReason, rec.error);
		assert.match(sentence, /used up its token limit before it finished\. .*progress was saved: press Continue/);
		assert.match(original ?? '', /^Token limit reached: [\d,]+ of 10,000 tokens counted/);
		assert.ok(rec.progress, 'progress saved');
		// Copy all steps has the same usage lines as the card (cached part, saved progress)
		const log = formatAiAgentLog({ ...rec, usage: { ...rec.usage, cached: 3000 } }, 'AI Agent').split('\n');
		assert.ok(log.some(l => /^Tokens: input [\d,]+ \(of which cached 3,000\), output [\d,]+\. Toward the token limit/.test(l)), log.slice(0, 5).join(' | '));
		assert.ok(log.includes('Progress saved after this run. Continue goes on from where it stopped with a new budget; Run starts over.'));
		assert.strictEqual(rec.progress!.rounds, 1);
		assert.ok(!rec.progress!.text.includes(KEY), 'the API key never reaches the saved progress');
		assert.match(rec.progress!.text, /=== WHAT WAS DONE IN ROUND 1 ===/);
		assert.match(rec.progress!.text, /=== LAST STEPS OF ROUND 1/);

		// saved in the card value and read back
		const stored = JSON.parse(JSON.stringify(buildAiAgentTicketValue(pickAiAgentConfig({}), rec)));
		const back = pickAiAgentRunRecord(stored)!;
		assert.deepStrictEqual(back.progress, rec.progress);
		assert.deepStrictEqual(pickAiAgentProgress(stored.progress), rec.progress);

		// Continue: a fresh budget; the first message carries the progress; the totals add up
		const second = await runCard({ agentMaxTokens: 10000 }, [{ text: 'Final notes written.', usage: { input: 3000, output: 50 } }], { resume: back.progress });
		assert.strictEqual(second.record.stopReason, 'done');
		const firstMsg = String((second.transport.requests[0].body.messages as { content: string }[])[1].content);
		assert.match(firstMsg, /^Goal:\nInvestigate and write notes\.\n\n=== YOUR PROGRESS FROM THE EARLIER RUN/);
		assert.ok(firstMsg.includes(back.progress!.text));
		assert.strictEqual(second.record.round, 2);
		assert.strictEqual(second.record.allRounds!.steps, rec.steps + 1);
		// CI-247: Continue goes on with the saved plan (no second plan call)
		assert.strictEqual(second.record.allRounds!.input, rec.usage.input + 3000);
		assert.strictEqual(second.record.progress, undefined, 'a finished run has nothing to continue');
		assert.strictEqual(second.record.output, 'Final notes written.');
	});

	test('card: Stop keeps the progress; a workflow node (no ticket) saves none', async () => {
		const call: ScriptedReply = { tools: [{ name: 'anyagent_get_ticket_data', args: {} }], usage: { input: 100, output: 10 } };
		const stopped = await runCard({ agentMaxSteps: 3 }, () => call);
		assert.strictEqual(stopped.record.stopReason, 'max_steps');
		assert.ok(stopped.record.progress);
		const node = await runCard({ agentMaxSteps: 3 }, () => call, { ticket: undefined });
		assert.strictEqual(node.record.progress, undefined);
		assert.doesNotMatch(node.record.error ?? '', /Continue/);
	});

	test('card: a run that answered early after the wrap-up message keeps its answer and saves progress for Continue', async () => {
		const { record } = await runCard({ agentMaxSteps: 6 }, (r: unknown) => JSON.stringify((r as { body: unknown }).body).includes('You are close to your step limit') ? { text: 'Partial findings: ANYAG-0001 checked; the rest is left.', usage: { input: 100, output: 10 } } : { tools: [{ name: 'anyagent_get_ticket_data', args: {} }], usage: { input: 100, output: 10 } });
		assert.strictEqual(record.stopReason, 'done');
		assert.strictEqual(record.wrappedUp, 'steps');
		assert.strictEqual(record.output, 'Partial findings: ANYAG-0001 checked; the rest is left.');
		assert.ok(record.progress, 'Continue can go on');
		assert.ok(record.notices.includes(WRAPPED_UP_NOTICE));
	});

	test('CI-211: wrapped up near a limit, then "goal not reached": the run fails, but its progress is saved and Continue goes on from it', async () => {
		const wrapped = (r: unknown) => JSON.stringify((r as { body: unknown }).body).includes('You are close to your step limit');
		const { record } = await runCard({ agentMaxSteps: 6 }, (r: unknown) => wrapped(r)
			? { tools: [{ name: GOAL_NOT_REACHED_TOOL, args: { reason: 'Read 2 of 5 tickets; ANYAG-0003 to ANYAG-0005 are left. NOTES-END-211' } }], usage: { input: 100, output: 10 } }
			: { tools: [{ name: 'anyagent_get_ticket_data', args: {} }], usage: { input: 100, output: 10 } });
		assert.strictEqual(record.wrappedUp, 'steps');
		assert.strictEqual(record.goalNotReached, true);
		assert.strictEqual(record.stopReason, 'error', 'still a failed run (the workflow takes its failure path)');
		assert.match(record.error ?? '', /^The AI Agent could not reach its goal/);
		assert.ok(record.progress, 'progress saved: the card shows Continue');
		assert.ok(record.notices.includes(WRAPPED_UP_NOT_REACHED_NOTICE));
		assert.match(WRAPPED_UP_NOT_REACHED_NOTICE, /goal is not reached yet\. Its progress was saved: press Continue/);
		assert.ok(!record.notices.includes(WRAPPED_UP_NOTICE));
		// saved in the card value; Continue sends the saved notes and finishes
		const back = pickAiAgentRunRecord(JSON.parse(JSON.stringify(buildAiAgentTicketValue(pickAiAgentConfig({}), record))))!;
		assert.deepStrictEqual(back.progress, record.progress);
		const second = await runCard({ agentMaxSteps: 6 }, [{ text: 'All 5 tickets read.', usage: { input: 100, output: 10 } }], { resume: back.progress });
		const firstMsg = String((second.transport.requests[0].body.messages as { content: string }[])[1].content);
		assert.match(firstMsg, /=== YOUR PROGRESS FROM THE EARLIER RUN/);
		assert.ok(firstMsg.includes(back.progress!.text));
		assert.strictEqual(second.record.stopReason, 'done');
		assert.strictEqual(second.record.round, 2);
		// a run that was NOT wrapped up and says goal not reached saves nothing (it finished its work and failed)
		const plain = await runCard({ agentMaxSteps: 20 }, [{ tools: [{ name: GOAL_NOT_REACHED_TOOL, args: { reason: 'No access.' } }] }]);
		assert.strictEqual(plain.record.goalNotReached, true);
		assert.strictEqual(plain.record.progress, undefined);
	});

	test('whatWasDone: files read, commands, searches and files written, numbered one per line', () => {
		const trace = [
			{ kind: 'tool', tool: 'anyagent_read_file', args: '{"path":"src/a.ts"}' },
			{ kind: 'tool', tool: 'anyagent_read_file', args: '{"path":"src/b.ts"}' },
			{ kind: 'tool', tool: 'anyagent_run_command', args: '{"command":"grep -rn foo src"}' },
			{ kind: 'tool', tool: 'anyagent_search_files', args: '{"query":"foo"}' },
			{ kind: 'tool', tool: 'anyagent_write_file', args: '{"path":"notes.md"}' },
			{ kind: 'thinking' }
		];
		const text = whatWasDone(trace, [{ kind: 'file_created', id: '/p/notes.md', title: 'notes.md', open: 'file', target: '/p/notes.md', tool: 'anyagent_write_file' }]);
		assert.deepStrictEqual(text.split('\n'), [
			'1. Read 2 files: src/a.ts; src/b.ts.',
			'2. Ran 1 command, for example: grep -rn foo src.',
			'3. Searched 1 time for: "foo".',
			'4. Wrote or changed 1 file: notes.md (created).'
		]);
	});

	// ---------------------------------------------------------------------------------------------------------
	// limits are the user's choice (No limit)
	// ---------------------------------------------------------------------------------------------------------

	test('limits: unset steps / tokens = no limit, time 2 hours by default; explicit numbers kept; 0 = no limit; time up to 24 h', () => {
		const d = effectiveAiAgentConfig({}, {});
		assert.deepStrictEqual([d.agentMaxSteps, d.agentTimeLimitSec, d.agentMaxTokens], [undefined, 7200, undefined]);
		const own = effectiveAiAgentConfig({}, pickAiAgentConfig({ agentMaxSteps: 30, agentTimeLimitSec: 600, agentMaxTokens: 500000 }));
		assert.deepStrictEqual([own.agentMaxSteps, own.agentTimeLimitSec, own.agentMaxTokens], [30, 600, 500000]);
		const none = effectiveAiAgentConfig(pickAiAgentConfig({ agentMaxSteps: 50, agentTimeLimitSec: 600 }), pickAiAgentConfig({ agentMaxSteps: 0, agentTimeLimitSec: 0, agentMaxTokens: 0 }));
		assert.deepStrictEqual([none.agentMaxSteps, none.agentTimeLimitSec, none.agentMaxTokens], [undefined, undefined, undefined], 'a ticket\'s No limit wins over the template\'s number');
		assert.strictEqual(effectiveAiAgentConfig({}, pickAiAgentConfig({ agentTimeLimitSec: 50000 })).agentTimeLimitSec, 50000);
		assert.strictEqual(effectiveAiAgentConfig({}, pickAiAgentConfig({ agentTimeLimitSec: 999999 })).agentTimeLimitSec, 86400);
	});

	test('card: no limits at all: the run goes on past the old defaults until the goal is done; the prompt says no limits', async () => {
		let i = 0;
		const { record, transport } = await runCard({ agentMaxSteps: 0, agentTimeLimitSec: 0, agentMaxTokens: 0 }, () => ++i <= 45 ? { tools: [{ name: 'anyagent_get_ticket_data', args: {} }], usage: { input: 30000, output: 10 } } : { text: 'All done.', usage: { input: 100, output: 5 } });
		assert.strictEqual(record.stopReason, 'done');
		assert.strictEqual(record.steps, 46, 'more than the old 40-step default');
		assert.ok(record.usage.total > 800000, 'more than the old 800000-token default');
		assert.strictEqual(record.wrappedUp, undefined, 'no wrap-up without a limit');
		assert.match(String((transport.requests[0].body.messages as { content: string }[])[0].content), /Limits: none are set, so work until the goal is done/);
	});

	test('card: an explicit step limit is respected; Stop ends a run with no limits and saves its progress', async () => {
		const call: ScriptedReply = { tools: [{ name: 'anyagent_get_ticket_data', args: {} }], usage: { input: 100, output: 10 } };
		const limited = await runCard({ agentMaxSteps: 5, agentTimeLimitSec: 0 }, () => call);
		assert.deepStrictEqual([limited.record.stopReason, limited.record.steps], ['max_steps', 5]);
		const cts = new CancellationTokenSource();
		let n = 0;
		const stopped = await runCard({ agentMaxSteps: 0, agentTimeLimitSec: 0, agentMaxTokens: 0 }, () => { if (++n === 4) { cts.cancel(); } return call; }, { token: cts.token });
		assert.strictEqual(stopped.record.stopReason, 'cancelled');
		assert.ok(stopped.record.steps >= 3 && stopped.record.steps <= 4);
		assert.ok(stopped.record.progress, 'Continue can go on');
		assert.match(stopped.record.error ?? '', /^The run was stopped before it finished\./);
		cts.dispose();
	});

	test('engine: the time limit is still enforced, and the wrap-up comes from the time limit when steps / tokens have none', async () => {
		const transport = new FakeLlmTransport(() => ({ tools: [{ name: 'anyagent_read_file', args: { path: 'a' } }], usage: { input: 10, output: 1 }, delayMs: 30 }));
		const result = await runAgentLoop(transport, req({ maxSteps: Number.POSITIVE_INFINITY, timeLimitMs: 600, longRun: { wrapUp: AGENT_WRAP_UP } }), { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'timeout');
		assert.strictEqual(result.wrappedUp, 'time');
		assert.ok(transport.requests.some(r => (r.body.messages as { content: string }[]).some(m => /You are close to your time limit/.test(String(m.content)))));
	});

	test('renderTranscript keeps the newest results longer and drops the oldest items to fit', () => {
		const items = Array.from({ length: 10 }, (_, i) => ({ kind: 'tool' as const, name: 'anyagent_read_file', args: { path: `f${i}` }, text: 'y'.repeat(1000) + `END${i}` }));
		const t = renderTranscript(items, { maxChars: 1500, recentResults: 1, recentResultChars: 2000, olderResultChars: 100 });
		assert.ok(t.length <= 1700, String(t.length));
		assert.match(t, /END9/);
		assert.doesNotMatch(t, /END8/);
		assert.match(t, /^\[\d+ earlier items left out\]/);
	});
});
