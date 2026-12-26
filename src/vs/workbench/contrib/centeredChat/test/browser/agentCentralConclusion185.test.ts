/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, IAgentLoopProvider, IAgentLoopRequest } from '../../../aiAgent/common/agentLoop.js';
import { TOOLS_OFF_MESSAGE, TOOLS_OFF_NOTICE, toolsOffDue, wrapUpDue, wrapUpNotice } from '../../../aiAgent/common/agentLongRun.js';
import { runAgentLoop } from '../../../aiAgent/browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { AGENT_CENTRAL_ANSWER_RULE, AGENT_CENTRAL_WRAP_UP, buildConclusionRequest, centralLongRun, CONCLUSION_SYSTEM_PROMPT, finalizeConclusion, isMostlyChinese, needsConclusionCall, splitAnswerAndSteps, stepsFoldLabel, wrapUpRowLabel } from '../../common/agentCentralConclusion.js';
import { agentCentralStepLimitMessage } from '../../common/agentCentralHistory.js';
import { AgentCentralRepeatedReads, READ_LOOP_REMINDER } from '../../common/agentCentralRepeatReads.js';
import { AGENT_CENTRAL_MAX_STEPS } from '../../common/agentCentralTools.js';
import { CenteredChatWidget } from '../../browser/centeredChatWidget.js';
import { webChatCopyText, webChatText } from '../../common/agentCentralWebChat.js';
import { ticketOverviewForAi, ticketReadForAi, TICKET_OVERVIEW_AT_CHARS } from '../../../workspacesExplorer/common/ticketOverview.js';

/*
 * UI-185 (ANYAG-0902): Agent Central answers lead with the conclusion: the prompt rule, the wrap-up and the tool-free
 * last steps before the step limit, the conclusion call at the limit, the read-loop reminder, the answer-first layout
 * (the steps folded, never cut) and the overview of a very large ticket.
 */
suite('UI-185 Agent Central: the conclusion first', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const tool = (name: string, extra = '') => `> **AI Invoking Tool:** \`${name}\`\n>\n> **Parameters:**\n> \`\`\`json\n> {"a": 1}\n> \`\`\`\n>\n> **Result:**\n> \`\`\`json\n> {"ok": true${extra}}\n> \`\`\`\n> **Tool Completed Successfully**`;

	test('the system prompt rule: one-sentence conclusion, 3-5 points, next step, user language, cheap source, about 5 calls for a summary, whole card in one call; short', () => {
		const prompt = (CenteredChatWidget as unknown as { readonly ANYAGENT_SYSTEM_PROMPT: string }).ANYAGENT_SYSTEM_PROMPT;
		assert.ok(prompt.includes(AGENT_CENTRAL_ANSWER_RULE));
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /one-sentence conclusion/);
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /3 to 5 short points/);
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /suggested next step/);
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /language of the user's message/);
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /how you understood it/);
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /about 5 tool calls/);
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /field_path '\/Custom\/<card>'/);
		// CI-215: + the evidence, estimate and earlier-messages rules
		assert.ok(AGENT_CENTRAL_ANSWER_RULE.length < 1400, `rule is ${AGENT_CENTRAL_ANSWER_RULE.length} chars`);
	});

	test('wrap-up wiring: Agent Central uses the CI-191 wrap-up (told at step 255 of 300), tools off for the last 3 steps', () => {
		const lr = centralLongRun();
		assert.strictEqual(lr.wrapUp, AGENT_CENTRAL_WRAP_UP);
		assert.strictEqual(lr.stubs, undefined, 'no stubs: Agent Central keeps its CI-188 compaction');
		assert.strictEqual(lr.foldAtChars, undefined, 'no notes call');
		const state = (steps: number) => ({ steps, maxSteps: AGENT_CENTRAL_MAX_STEPS, tokens: 0, lastStepTokens: 0, elapsedMs: 0, avgStepMs: 0 });
		assert.strictEqual(wrapUpDue(state(254), lr.wrapUp), undefined);
		assert.strictEqual(wrapUpDue(state(255), lr.wrapUp), 'steps');
		assert.strictEqual(toolsOffDue(lr.wrapUp, 4, 'steps'), false);
		assert.strictEqual(toolsOffDue(lr.wrapUp, 3, 'steps'), true);
		assert.strictEqual(toolsOffDue(lr.wrapUp, undefined, 'time'), true, 'a wrap-up for the time limit turns the tools off');
		assert.strictEqual(toolsOffDue(undefined, 1, 'steps'), false, 'the AI Agent card keeps its tools');
		assert.strictEqual(wrapUpRowLabel(wrapUpNotice('steps')), 'Close to the step limit: asked the AI to stop reading and answer');
		assert.strictEqual(wrapUpRowLabel(TOOLS_OFF_NOTICE), 'Last steps: tools turned off, the AI writes its answer');
		assert.strictEqual(wrapUpRowLabel('other'), undefined);
	});

	test('engine: a model that keeps calling tools gets the wrap-up before the limit, then requests without tools, and answers', async () => {
		const provider: IAgentLoopProvider = { providerId: 'custom-openai', model: 'fake', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' };
		const tools = [{ name: 'anyagent_get_ticket_data', description: 'read', inputSchema: { type: 'object', properties: {} } }];
		// a stubborn model: tool calls while it has tools; text once the tools are gone
		const transport = new FakeLlmTransport((r): ScriptedReply => r.body.tools ? { tools: [{ name: 'anyagent_get_ticket_data', args: { n: Math.random() } }] } : { text: 'CONCLUSION: you worked on X.' });
		const req: IAgentLoopRequest = { provider, systemPrompt: 'S', userMessage: 'Q', tools, effort: 'default' as AgentEffort, maxSteps: 40, longRun: centralLongRun() };
		const result = await runAgentLoop(transport, req, { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		const has = (i: number, re: RegExp) => (transport.requests[i].body.messages as { content: unknown }[]).some(m => re.test(String(m.content)));
		const wrapAt = transport.requests.findIndex((_, i) => has(i, /You are close to your step limit \(6 steps left\)\..*Start that answer with the conclusion/));
		assert.strictEqual(wrapAt, 34, 'the wrap-up goes with request 35 (6 steps left)');
		const offAt = transport.requests.findIndex(r => !r.body.tools);
		assert.strictEqual(offAt, 37, 'request 38 (3 steps left) has no tools');
		assert.ok(has(offAt, new RegExp(TOOLS_OFF_MESSAGE.slice(0, 30))));
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.finalText, 'CONCLUSION: you worked on X.');
		assert.strictEqual(result.steps, 38);
		assert.ok(result.notices.includes(TOOLS_OFF_NOTICE));
		assert.ok(result.progress?.recent, 'the steps are kept for a conclusion call');
	});

	test('engine: Anthropic keeps the tool definitions (the conversation has tool calls) with tool_choice none in the last steps', async () => {
		const provider: IAgentLoopProvider = { providerId: 'anthropic', model: 'claude-sonnet-4-5', apiKey: 'k' };
		const tools = [{ name: 'anyagent_get_ticket_data', description: 'read', inputSchema: { type: 'object', properties: {} } }];
		const transport = new FakeLlmTransport((r): ScriptedReply => r.body.tool_choice ? { text: 'Answer.' } : { tools: [{ name: 'anyagent_get_ticket_data', args: { n: Math.random() } }] });
		const result = await runAgentLoop(transport, { provider, systemPrompt: 'S', userMessage: 'Q', tools, effort: 'default' as AgentEffort, maxSteps: 10, longRun: centralLongRun() }, { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		const off = transport.requests.findIndex(r => !!r.body.tool_choice);
		assert.strictEqual(off, 7, 'request 8 of 10 (3 steps left)');
		assert.deepStrictEqual(transport.requests[off].body.tool_choice, { type: 'none' });
		assert.ok(Array.isArray(transport.requests[off].body.tools));
		assert.strictEqual(result.finalText, 'Answer.');
	});

	test('at the limit with no words after the last tool call: the conclusion call is needed; with words or done: not', () => {
		assert.strictEqual(needsConclusionCall('max_steps', `Let me look.\n\n${tool('anyagent_get_ticket_data')}\n\n`), true);
		assert.strictEqual(needsConclusionCall('max_steps', `${tool('anyagent_get_ticket_data')}\n\nYou worked on X.`), false);
		assert.strictEqual(needsConclusionCall('done', tool('anyagent_get_ticket_data')), false);
		assert.strictEqual(needsConclusionCall('max_steps', ''), true);
	});

	test('the conclusion call: prompt asks for the summary format, request carries the question and what was read; reply cleaned', () => {
		assert.match(CONCLUSION_SYSTEM_PROMPT, /one-sentence conclusion/);
		assert.match(CONCLUSION_SYSTEM_PROMPT, /3 to 5 short points/);
		assert.match(CONCLUSION_SYSTEM_PROMPT, /suggested next step/);
		assert.match(CONCLUSION_SYSTEM_PROMPT, /did not check yet/);
		assert.match(CONCLUSION_SYSTEM_PROMPT, /language of the user's message/);
		const msg = buildConclusionRequest('总结一下我最近的操作', { notes: 'NOTES-1', recent: 'Result of anyagent_get_ticket_data: END-READ' });
		assert.ok(msg.includes('总结一下我最近的操作') && msg.includes('NOTES-1') && msg.includes('END-READ'));
		assert.match(buildConclusionRequest('q', undefined), /\(nothing was read\)/);
		assert.strictEqual(finalizeConclusion('<think>x</think>\n Answer. '), 'Answer.');
		assert.strictEqual(finalizeConclusion('  '), undefined);
		assert.strictEqual(finalizeConclusion(undefined), undefined);
	});

	test('the step-limit line: kept when the conclusion call failed; says the answer above is from what was read; Chinese for a Chinese question', () => {
		assert.strictEqual(agentCentralStepLimitMessage(40), '**I stopped after 40 steps** (the most I take for one message) before I finished. Say "continue" and I will go on from here.');
		assert.match(agentCentralStepLimitMessage(40, false, true), /the answer above is from what I read so far\. Say "continue"/);
		assert.match(agentCentralStepLimitMessage(40, false, true, true), /^\*\*我在 40 步后停下了\*\*.*上面的回答来自目前读到的内容。回复"继续"/);
		assert.match(agentCentralStepLimitMessage(40, false, false, true), /回复"继续"/);
		assert.match(agentCentralStepLimitMessage(60, true, false, true), /已建好的部分已保存/);
		assert.strictEqual(isMostlyChinese('你帮我总结一下我最近上面的一些操作都是写什么东西'), true);
		assert.strictEqual(isMostlyChinese('总结一下 DEMOW-0117 的 AI Agent card'), true);
		assert.strictEqual(isMostlyChinese('Summarize what I did on DEMOW-0117'), false);
	});

	test('answer first: the text after the last tool call is the answer; the steps keep every tool block whole', () => {
		const steps = `I will read the ticket.\n\n${tool('anyagent_get_ticket_data', ', "x": "END-OF-RESULT-1"')}\n\n${tool('anyagent_list_files')}\n\nNow the folders.\n\n${tool('anyagent_list_files', ', "y": "END-OF-RESULT-3"')}`;
		const text = `${steps}\n\nYou worked on the login page.\n\n1. A\n2. B`;
		const p = splitAnswerAndSteps(text);
		assert.strictEqual(p.toolCalls, 3);
		assert.strictEqual(p.answer, 'You worked on the login page.\n\n1. A\n2. B');
		assert.strictEqual(p.steps, steps, 'nothing of the steps is cut or left out');
		assert.strictEqual(`${p.steps}\n\n${p.answer}`, text);
		const plain = splitAnswerAndSteps('Just an answer.');
		assert.deepStrictEqual(plain, { answer: 'Just an answer.', steps: '', toolCalls: 0 });
		const running = splitAnswerAndSteps(`Reading.\n\n${tool('anyagent_get_ticket_data')}\n\n`);
		assert.strictEqual(running.answer, '');
		assert.strictEqual(stepsFoldLabel(31), 'Steps (31 tool calls)');
		assert.strictEqual(stepsFoldLabel(1), 'Steps (1 tool call)');
	});

	test('AnyAgent Web: the answer first, then the tools line; Copy keeps the answer as written (tool blocks whole)', () => {
		const content = `Let me look.\n\n${tool('anyagent_get_ticket_data', ', "x": "END-OF-RESULT-W"')}\n\nYou worked on X.`;
		const shown = webChatText('assistant', content, undefined);
		assert.ok(shown.startsWith('You worked on X.'), shown);
		assert.match(shown, /\[Tools used: anyagent_get_ticket_data\]/);
		const copy = webChatCopyText('assistant', content, undefined, shown, undefined)!;
		assert.ok(copy.startsWith('Let me look.') && copy.includes('END-OF-RESULT-W') && copy.endsWith('You worked on X.'));
		assert.strictEqual(webChatText('assistant', 'Plain.', undefined), 'Plain.');
	});

	test('read loop: 4 reads in a row of one ticket under /Custom get the reminder once; a folder dive a/ -> a/src -> a/src/vs too', () => {
		const r = new AgentCentralRepeatedReads();
		const read = (f: string) => r.readLoopReminder('anyagent_get_ticket_data', { workspace_id: 'DEMOW', ticket_id: 'DEMOW-0116', field_path: f });
		assert.strictEqual(read('/Custom/Agent/agentGoal'), undefined);
		assert.strictEqual(read('/Custom/Agent/agentTools'), undefined);
		assert.strictEqual(read('/Custom/Agent/targetModel'), undefined);
		assert.strictEqual(read('/Custom/Agent 2/agentGoal'), READ_LOOP_REMINDER);
		assert.strictEqual(read('/Custom/Agent 2/agentTools'), undefined, 'once per loop');
		assert.match(READ_LOOP_REMINDER, /^You have enough to answer; answer now\./);
		// another call ends the loop
		r.readLoopReminder('anyagent_query_workspace_tree', {});
		assert.strictEqual(read('/Custom/A/x'), undefined);
		const list = (folder: string) => r.readLoopReminder('anyagent_list_files', { folder });
		assert.strictEqual(list('a/'), undefined);
		assert.strictEqual(list('a/src'), undefined);
		assert.strictEqual(list('a/src/vs'), READ_LOOP_REMINDER);
		// listing side folders is not a dive
		const r2 = new AgentCentralRepeatedReads();
		assert.strictEqual(r2.readLoopReminder('anyagent_list_files', { folder: 'a' }), undefined);
		assert.strictEqual(r2.readLoopReminder('anyagent_list_files', { folder: 'b' }), undefined);
		assert.strictEqual(r2.readLoopReminder('anyagent_list_files', { folder: 'c' }), undefined);
		// whole-ticket reads (no field_path) are not a field loop
		const r3 = new AgentCentralRepeatedReads();
		for (let i = 0; i < 5; i++) {
			assert.strictEqual(r3.readLoopReminder('anyagent_get_ticket_data', { ticket_id: `T-${i}` }), undefined);
		}
	});

	test('a very large ticket read is an overview: basics, summary, every field with size and field_path; small ones unchanged', () => {
		const big = 'x'.repeat(50000);
		const data = {
			workspace_id: 'DEMOW', ticket_id: 'DEMOW-0116', ticket_path: '/DEMOW-0116', ticket_type: 'freestyle', title: 'Big', description: 'short', status: 'In Progress', priority: 'Medium', labels: [],
			parent_ticket_path: '/', parent_ticket_id: 'DEMOW-0000', children: [{ ticket_id: 'DEMOW-0117', title: 'Child', status: 'Todo', full_path: '/DEMOW-0116/DEMOW-0117', ticket_type: 'task' }],
			self_defined_data: { 'Agent 1': { agentGoal: 'G', agentTools: ['tickets.read'], lastRun: big }, Notes: 'n' },
			links: { link_to: 'None' }, schema_definition: { fields: [] },
			ticket_summary: { summary: 'SUMMARY-TEXT', entries_after_summary_shown: Array.from({ length: 20 }, (_, i) => ({ file: `w${i}`, text: 'y'.repeat(2000) })) }
		};
		const o = ticketReadForAi(data);
		assert.strictEqual(o.overview, true);
		assert.match(String(o.note), /too large to return whole/);
		assert.match(String(o.note), /do not read its parts one by one/);
		assert.strictEqual(o.title, 'Big');
		assert.strictEqual(o.status, 'In Progress');
		const fields = o.fields as { field_path: string; characters: number; keys?: string[] }[];
		const agent = fields.find(f => f.field_path === '/Custom/Agent 1')!;
		assert.ok(agent.characters > 50000);
		assert.deepStrictEqual(agent.keys, ['agentGoal', 'agentTools', 'lastRun']);
		assert.ok(fields.some(f => f.field_path === '/Custom/Notes'));
		assert.ok(JSON.stringify(o).length < 12000, `overview is ${JSON.stringify(o).length} chars`);
		assert.strictEqual((o.ticket_summary as { summary: string }).summary, 'SUMMARY-TEXT');
		assert.strictEqual(((o.ticket_summary as { entries_after_summary_shown: unknown[] }).entries_after_summary_shown).length, 5);
		assert.strictEqual(ticketReadForAi({ ticket_id: 'S', self_defined_data: { a: 1 } }).overview, undefined, 'a small ticket is unchanged');
		assert.ok(TICKET_OVERVIEW_AT_CHARS < 40000, 'below the 40k tool result cut');
		assert.strictEqual(ticketOverviewForAi({ ticket_id: 'E' }, 1).ticket_id, 'E', 'no fields: still an overview');
	});
});
