/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_CENTRAL_SUMMARY_KEEP_CHARS, AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT, AGENT_CENTRAL_SUMMARY_TRIGGER_CHARS, AGENT_CENTRAL_SUMMARY_TURN_ACK, AGENT_CENTRAL_SUMMARY_TURN_INTRO, buildHistoryWithSummary, buildSummaryRequest, coveredCount, finalizeSummary, IChatSummary, planCompression, prepareAgentCentralHistory } from '../../common/agentCentralCompression.js';
import { buildAgentCentralHistory } from '../../common/agentCentralHistory.js';

/*
 * CI-160 (ANYAG-0701): an Agent Central chat that grows long is summarized by its own model, incrementally; the summary
 * and the newest turns are sent; nothing is called below the limit; a failed call falls back to the newest turns.
 */
suite('CI-160 Agent Central chat compression', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	type Msg = { role: 'user' | 'assistant'; content: string };
	/** `pairs` question/answer pairs of about `size` characters each message. */
	function chat(pairs: number, size = 1000, start = 0): Msg[] {
		const out: Msg[] = [];
		for (let i = start; i < start + pairs; i++) {
			out.push({ role: 'user', content: `Q${i} ` + 'q'.repeat(size) });
			out.push({ role: 'assistant', content: `A${i} ` + 'a'.repeat(size) });
		}
		return out;
	}
	const summary = (text: string, covered: number): IChatSummary => ({ text, coveredCount: covered, updatedAt: 1 });

	test('a short chat is not compressed and is sent as before', async () => {
		const messages = chat(5);
		assert.strictEqual(planCompression(messages, undefined), undefined);
		let calls = 0;
		const r = await prepareAgentCentralHistory(messages, undefined, async () => { calls++; return 'x'; }, CancellationToken.None);
		assert.strictEqual(calls, 0);
		assert.deepStrictEqual(r.history, buildAgentCentralHistory(messages));
		assert.strictEqual(r.summary, undefined);
		assert.strictEqual(r.error, undefined);
	});

	test('just over the limit: the oldest half is summarized, ending before a user message', () => {
		// 13 pairs of ~1003 chars = ~26k > 24k
		const messages = chat(13);
		const plan = planCompression(messages, undefined);
		assert.ok(plan);
		assert.strictEqual(plan.from, 0);
		assert.strictEqual(plan.to, 12); // half of 26 messages = 13, the user boundary at or below it
		assert.strictEqual(messages[plan.to].role, 'user');
	});

	test('the threshold is the characters as sent (tool blocks shortened)', () => {
		const toolBlock = '> **AI Invoking Tool:** `anyagent_get_ticket_data`\n>\n> **Result:**\n> ' + 'r'.repeat(5000);
		const messages: Msg[] = [];
		for (let i = 0; i < 10; i++) {
			messages.push({ role: 'user', content: `q${i}` }, { role: 'assistant', content: `done ${i}\n\n${toolBlock}` });
		}
		// raw text is ~50k, but as sent each answer is one short line
		assert.strictEqual(planCompression(messages, undefined), undefined);
	});

	test('incremental: only the turns after the summary are counted and read', async () => {
		const messages = chat(20);
		const old = summary('OLD SUMMARY with code word ORCHID-42', 24);
		// 16 messages after the summary = ~16k: below the limit, no call, summary + recent turns are sent
		let calls = 0;
		const r1 = await prepareAgentCentralHistory(messages.slice(0, 40), old, async () => { calls++; return 'x'; }, CancellationToken.None);
		assert.strictEqual(calls, 0);
		assert.strictEqual(r1.history[0].role, 'user');
		assert.ok(r1.history[0].text.startsWith(AGENT_CENTRAL_SUMMARY_TURN_INTRO));
		assert.ok(r1.history[0].text.includes('ORCHID-42'));
		assert.strictEqual(r1.history[1].text, AGENT_CENTRAL_SUMMARY_TURN_ACK);
		assert.ok(r1.history[2].text.startsWith('Q12 '));

		// more turns: the new part goes over the limit; the model reads the old summary + only messages 24..
		const longer = chat(30);
		let request = '';
		let system = '';
		const r2 = await prepareAgentCentralHistory(longer, old, async (s, u) => { system = s; request = u; return 'NEW SUMMARY ORCHID-42'; }, CancellationToken.None);
		assert.strictEqual(system, AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT);
		assert.ok(request.includes('OLD SUMMARY with code word ORCHID-42'));
		assert.ok(!request.includes('Q11 '), 'messages already in the summary are not read again');
		assert.ok(request.includes('Q12 '));
		assert.ok(r2.summary);
		assert.strictEqual(r2.summary.text, 'NEW SUMMARY ORCHID-42');
		assert.strictEqual(r2.summary.coveredCount, 24 + 18); // 36 messages after the summary, half = 18
		assert.ok(r2.history[0].text.includes('NEW SUMMARY ORCHID-42'));
		assert.ok(r2.history[2].text.startsWith('Q21 '));
	});

	test('one compression reads at most the fold limit; the rest waits for the next send', () => {
		const messages = chat(40, 3000); // ~240k
		const plan = planCompression(messages, undefined, { foldMaxChars: 20000 });
		assert.ok(plan);
		assert.ok(plan.to <= 8, `fold of ${plan.to} messages`);
		assert.ok(plan.to >= 2);
		// a single pair larger than the fold limit is still summarized (at least one turn)
		const big = chat(10, 30000);
		const p2 = planCompression(big, undefined, { foldMaxChars: 1000 });
		assert.deepStrictEqual(p2, { from: 0, to: 2 });
	});

	test('below the limit every turn after the summary is sent (no 16-turn cap that would lose turns)', () => {
		const messages = chat(30, 100);
		const h = buildHistoryWithSummary(messages, summary('S', 4));
		assert.strictEqual(h.length, 2 + 56);
		assert.ok(h[2].text.startsWith('Q2 '));
	});

	test('no user message to end at: nothing to summarize', () => {
		const messages: Msg[] = [{ role: 'user', content: 'x'.repeat(40000) }];
		assert.strictEqual(planCompression(messages, undefined), undefined);
	});

	test('a failed call falls back to the newest turns (as before) and gives the original error', async () => {
		const messages = chat(30);
		const r = await prepareAgentCentralHistory(messages, undefined, async () => { throw new Error('HTTP 401: {"error":"invalid_api_key"}'); }, CancellationToken.None);
		assert.strictEqual(r.error, 'HTTP 401: {"error":"invalid_api_key"}');
		assert.strictEqual(r.summary, undefined);
		assert.deepStrictEqual(r.history, buildAgentCentralHistory(messages));
		// with an old summary, the old summary is still sent
		const old = summary('OLD', 10);
		const r2 = await prepareAgentCentralHistory(messages, old, async () => { throw new Error('boom'); }, CancellationToken.None);
		assert.strictEqual(r2.error, 'boom');
		assert.ok(r2.history[0].text.includes('OLD'));
		// an empty reply is a failure too
		const r3 = await prepareAgentCentralHistory(messages, undefined, async () => '  ', CancellationToken.None);
		assert.ok(r3.error && /empty summary/.test(r3.error));
	});

	test('a cancelled compression is neither saved nor reported', async () => {
		const messages = chat(30);
		const cts = new CancellationTokenSource();
		const r = await prepareAgentCentralHistory(messages, undefined, async () => { cts.cancel(); throw new Error('Canceled'); }, cts.token);
		assert.strictEqual(r.error, undefined);
		assert.strictEqual(r.summary, undefined);
		cts.dispose();
	});

	test('old chats without a summary, and broken summaries, work as before', () => {
		const messages = chat(4);
		assert.strictEqual(coveredCount(undefined, 8), 0);
		assert.strictEqual(coveredCount({ text: '', coveredCount: 4, updatedAt: 0 }, 8), 0);
		assert.strictEqual(coveredCount({ text: 'x', coveredCount: -3, updatedAt: 0 }, 8), 0);
		assert.strictEqual(coveredCount({ text: 'x', coveredCount: 99, updatedAt: 0 }, 8), 8);
		assert.deepStrictEqual(buildHistoryWithSummary(messages, undefined), buildAgentCentralHistory(messages));
		assert.deepStrictEqual(buildHistoryWithSummary(messages, { text: ' ', coveredCount: 2, updatedAt: 0 }), buildAgentCentralHistory(messages));
	});

	test('the summary request and the kept reply', () => {
		const req = buildSummaryRequest(undefined, [{ role: 'user', content: 'The code word is ORCHID-42.' }, { role: 'assistant', content: 'Noted.\n\n> **AI Invoking Tool:** `anyagent_create_ticket`\n> **Result:** big' }]);
		assert.ok(req.includes('(none yet)'));
		assert.ok(req.includes('User: The code word is ORCHID-42.'));
		assert.ok(req.includes('(AnyAgent record: tools called here: anyagent_create_ticket (1 time))'));
		assert.ok(!req.includes('**Result:** big'));
		assert.strictEqual(finalizeSummary('<think>hmm</think>\n Goals: x '), 'Goals: x');
		const long = finalizeSummary('s'.repeat(AGENT_CENTRAL_SUMMARY_KEEP_CHARS + 100));
		assert.ok(long.length < AGENT_CENTRAL_SUMMARY_KEEP_CHARS + 40);
		// the prompt asks for what the design keeps
		// UI-186: earlier requests are history with their outcome, never current goals or open items to do
		for (const k of ['Earlier requests, as history', 'with its outcome', 'Never write them as current goals, open items or a to-do list', 'decisions', 'ticket', 'template', 'standing preferences and corrections', 'code words']) {
			assert.ok(AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT.includes(k), k);
		}
		assert.ok(AGENT_CENTRAL_SUMMARY_TRIGGER_CHARS === 24000);
	});
});
