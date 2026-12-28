/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { AgentCentralProgress } from '../../../centeredChat/common/agentCentralProgress.js';
import { intentContextOf } from '../../../centeredChat/common/agentCentralConclusion.js';
import { AgentEffort, IAgentLoopProvider, IAgentLoopRequest, IAgentToolCall } from '../../common/agentLoop.js';
import { effectiveAiAgentConfig } from '../../common/aiAgentConfig.js';
import { answeredByConclusion, buildReplanRequest, IIntentEntry, IIntentStepEntry, entryText, groupedTimeline, IntentTracker, MAX_REPLANS_PER_ITEM, orderLine, parseIntentPlan, parseItemDone, parseReplan, parseVerdict, planBlock, readIntentTimeline, STEP_FIELDS, stepCallTexts, stripStepFields, timelineText, withStepFields } from '../../common/intentPlan.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { FakeLlmTransport, IRecordedRequest, isPlanRequest, isReplanRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * UI-188 (ANYAG-0916): the AI first lists what is asked (1-3 items, the order to do them in), says why before each step
 * and judges the result after it, re-plans an item that does not progress (at most MAX_REPLANS_PER_ITEM times), and the
 * user sees that as a timeline grouped by item.
 */
suite('UI-188 intent, reason per step, re-plan', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const PLAN3 = JSON.stringify({
		items: [
			{ title: 'Summarize what was done', done_when: 'the runs are listed', why_here: 'The run log of item 2 already lists most of it.' },
			{ title: 'Read the run log', done_when: 'the errors are named', why_here: 'First: its reading also answers most of item 1.' },
			{ title: 'Give suggestions', done_when: '3 suggestions', why_here: 'Last: it builds on 1 and 2.' }
		],
		order: [2, 1, 3],
		order_why: 'the run log answers most of item 1'
	});

	// ----- plan parsing -----

	test('plan: JSON with 3 items, the order and why per item; a fenced block and text around it are fine', () => {
		const { plan, fallback } = parseIntentPlan(`<think>hmm</think>Here it is:\n\`\`\`json\n${PLAN3}\n\`\`\``, 'Q');
		assert.strictEqual(fallback, undefined);
		assert.deepStrictEqual(plan.items.map(i => i.title), ['Summarize what was done', 'Read the run log', 'Give suggestions']);
		assert.deepStrictEqual(plan.order, [2, 1, 3]);
		assert.strictEqual(plan.orderWhy, 'the run log answers most of item 1');
		assert.strictEqual(plan.items[1].whyHere, 'First: its reading also answers most of item 1.');
	});

	test('plan: a bad order falls back to 1..n (a partial one keeps the named first); more than 3 items keep 3', () => {
		const items = [{ title: 'a' }, { title: 'b' }, { title: 'c' }, { title: 'd' }];
		assert.deepStrictEqual(parseIntentPlan(JSON.stringify({ items, order: [9, 'x'] }), 'Q').plan.order, [1, 2, 3]);
		assert.deepStrictEqual(parseIntentPlan(JSON.stringify({ items, order: [3] }), 'Q').plan.order, [3, 1, 2]);
		assert.strictEqual(parseIntentPlan(JSON.stringify({ items }), 'Q').plan.items.length, 3);
	});

	test('plan: one item drops the order notes (single-item plans skip the order)', () => {
		const { plan } = parseIntentPlan(JSON.stringify({ items: [{ title: 'Say hi', done_when: 'answered', why_here: 'x' }], order: [1], order_why: 'only one' }), 'hi');
		assert.deepStrictEqual(plan, { items: [{ title: 'Say hi', doneWhen: 'answered' }], order: [1] });
		assert.ok(!planBlock(plan).includes('Order:'));
	});

	test('plan: plain text fallback reads numbered lines, "done when" and an Order line (Chinese too)', () => {
		const en = parseIntentPlan('1. Read the log — done when: errors named\n2. Summarize - done when: 3 points\nOrder: 2 → 1, because the summary needs little', 'Q');
		assert.deepStrictEqual(en.plan.items, [{ title: 'Read the log', doneWhen: 'errors named' }, { title: 'Summarize', doneWhen: '3 points' }]);
		assert.deepStrictEqual(en.plan.order, [2, 1]);
		assert.strictEqual(en.plan.orderWhy, 'the summary needs little');
		assert.ok(en.fallback);
		const zh = parseIntentPlan('1、总结操作 完成标准：列出票\n2、分析意图\n顺序：2 → 1，因为意图决定总结重点', 'Q');
		assert.deepStrictEqual(zh.plan.items.map(i => i.title), ['总结操作', '分析意图']);
		assert.strictEqual(zh.plan.items[0].doneWhen, '列出票');
		assert.deepStrictEqual(zh.plan.order, [2, 1]);
	});

	test('plan: nothing readable makes the request one item, with a note why', () => {
		const r = parseIntentPlan('', '你帮我总结一下0116这张票做过的事情\n第二行');
		assert.deepStrictEqual(r.plan.items, [{ title: '你帮我总结一下0116这张票做过的事情', doneWhen: '' }]);
		assert.match(r.fallback ?? '', /one item/);
	});

	// ----- step fields -----

	test('step fields: added as optional properties; a field the tool already has is kept as it is and not taken out', () => {
		const r = withStepFields({ type: 'object', properties: { path: { type: 'string' }, step_why: { type: 'number' } }, required: ['path'] });
		assert.deepStrictEqual(r.added, [STEP_FIELDS.item, STEP_FIELDS.expect, STEP_FIELDS.last, STEP_FIELDS.progress, STEP_FIELDS.decision, STEP_FIELDS.done]);
		const props = (r.schema as { properties: Record<string, { type: string }>; required: string[] }).properties;
		assert.strictEqual(props.step_why.type, 'number', 'the tool\'s own field');
		assert.strictEqual(props.plan_item.type, 'integer');
		assert.deepStrictEqual((r.schema as { required: string[] }).required, ['path', 'step_expect'], 'UI-190: step_why / step_expect are required (only the ones added)');
		assert.deepStrictEqual(withStepFields({ type: 'string' }).added, []);
		const s = stripStepFields({ path: 'a', plan_item: 2, step_why: 7, last_result: 'not: no reader code', item_done: '1: covered' }, r.added);
		assert.deepStrictEqual(s.args, { path: 'a', step_why: 7 });
		assert.deepStrictEqual(s.fields, { item: 2, verdict: 'not', verdictWhy: 'no reader code', done: { item: 1, evidence: 'covered' } });
		assert.strictEqual(s.had, true);
		assert.deepStrictEqual(stripStepFields({ path: 'a' }), { args: { path: 'a' }, fields: {}, had: false }, 'missing fields: the call is unchanged');
	});

	test('verdicts and item_done: the usual spellings (English and Chinese); anything else is a reason without a verdict', () => {
		assert.deepStrictEqual(parseVerdict('met'), { verdict: 'met' });
		assert.deepStrictEqual(parseVerdict('partly - only 2 of 3 runs'), { verdict: 'partly', why: 'only 2 of 3 runs' });
		assert.deepStrictEqual(parseVerdict('NOT: the file has no reader code'), { verdict: 'not', why: 'the file has no reader code' });
		assert.deepStrictEqual(parseVerdict('未达成：日志是空的'), { verdict: 'not', why: '日志是空的' });
		assert.deepStrictEqual(parseVerdict('部分达成'), { verdict: 'partly' });
		assert.deepStrictEqual(parseVerdict('the log was long'), { why: 'the log was long' });
		assert.deepStrictEqual(parseVerdict(undefined), {});
		assert.deepStrictEqual(parseItemDone('2: the log lists 5 runs'), { item: 2, evidence: 'the log lists 5 runs' });
		assert.deepStrictEqual(parseItemDone(3), { item: 3, evidence: '' });
		assert.deepStrictEqual(parseItemDone('the answer is ready'), { evidence: 'the answer is ready' });
		assert.strictEqual(parseItemDone(''), undefined);
	});

	// ----- tracker -----

	const plan3 = () => parseIntentPlan(PLAN3, 'Q').plan;

	test('tracker: the first item in the order is worked on; the verdict goes to the previous step; 2 "not" in a row make a re-plan due', () => {
		const t = new IntentTracker(plan3());
		assert.strictEqual(t.activeItem, 2);
		const a = t.onCall('anyagent_read_run_log', { why: 'See the errors' }, 1);
		t.onResult(a, 'ok');
		assert.strictEqual(t.replanDue(), undefined);
		const b = t.onCall('anyagent_read_run_log', { item: 2, why: 'Older runs', verdict: 'not', verdictWhy: 'no errors in it' }, 2);
		t.onResult(b, 'ok');
		assert.strictEqual(t.replanDue(), undefined, 'one "not" is not enough');
		t.onCall('anyagent_read_file', { item: 2, why: 'The log file', verdict: 'not', verdictWhy: 'empty' }, 3);
		assert.deepStrictEqual(t.replanDue(), { item: 2, trigger: 'the last 2 steps did not meet their reason' });
		const e = t.timeline.entries[0];
		assert.ok(e.k === 'step' && e.verdict === 'not' && e.verdictWhy === 'no errors in it');
		// a "met" in between starts over
		const t2 = new IntentTracker(plan3());
		t2.onCall('x', {}, 1);
		t2.onCall('x', { verdict: 'not' }, 2);
		t2.onCall('x', { verdict: 'met' }, 3);
		t2.onCall('x', { verdict: 'not' }, 4);
		assert.strictEqual(t2.replanDue(), undefined);
	});

	test('tracker: no progress (UI-187) makes a re-plan due; re-plans are capped per item, then "could not finish" and the next item', () => {
		const t = new IntentTracker(plan3());
		const i = t.onCall('anyagent_read_file', {}, 1);
		t.onResult(i, 'blocked');
		assert.strictEqual(t.replanDue(), undefined);
		assert.deepStrictEqual(t.replanDue(true), { item: 2, trigger: 'the last calls brought nothing new' });
		for (let n = 0; n < MAX_REPLANS_PER_ITEM; n++) {
			assert.strictEqual(t.startReplan(2, 'x'), 'call');
			t.applyReplan(2, { answerNow: false, approach: `Approach ${n}`, why: 'w' });
		}
		assert.strictEqual(t.replanDue(), undefined, 'handled');
		assert.strictEqual(t.startReplan(2, '换了 2 次做法仍没有进展'), 'cap');
		assert.strictEqual(t.timeline.items[1].state, 'failed');
		assert.strictEqual(t.activeItem, 1, 'the next item in the order');
		assert.match(t.replanMessage(2, 'cap', 'Answer in Chinese (the user\'s language).'), /^PLAN CHANGE: item 2 \(Read the run log\) could not be finished after 2 changes of approach\. .* Go on with item 1\. Answer in Chinese/);
		const capped = t.timeline.entries.at(-1)!;
		assert.strictEqual(entryText(t.timeline, capped), 'Could not finish: 换了 2 次做法仍没有进展');
	});

	test('tracker: a re-plan may answer the item with what is known, or change the order of the items left (said so)', () => {
		const t = new IntentTracker(plan3());
		t.startReplan(2, 'x');
		t.applyReplan(2, { answerNow: false, approach: 'Read the work log instead', why: 'the run log is empty', order: [3, 2] });
		assert.deepStrictEqual(t.timeline.order, [3, 2, 1]);
		const e = t.timeline.entries.at(-1)!;
		assert.strictEqual(entryText(t.timeline, e), 'Changed approach: Read the work log instead, because the run log is empty (new order: 3 → 2 → 1)');
		assert.match(t.replanMessage(2, parseReplan(JSON.stringify({ decision: 'new_approach', approach: 'A', why: 'B' }))), /New approach: A Why: B New order of the items left: 3 → 2 → 1\. Do not repeat what was tried\.$/);
		t.startReplan(2, 'x');
		t.applyReplan(2, { answerNow: true, approach: '', why: 'nothing more to find' });
		assert.strictEqual(t.timeline.items[1].state, 'answered');
		assert.notStrictEqual(t.activeItem, 2);
	});

	test('tracker: item switching; an item marked done while working on another, with no step of its own, is "already covered by" the item done last (order 2 -> 1 -> 3)', () => {
		const t = new IntentTracker(plan3());
		t.onResult(t.onCall('anyagent_read_run_log', { item: 2, why: 'Read the newest runs' }, 1), 'ok');
		t.onResult(t.onCall('anyagent_read_run_log', { item: 2, why: 'Read the errors', verdict: 'met', done: { item: 2, evidence: '2 runs failed on the reader' } }, 2), 'ok');
		assert.strictEqual(t.timeline.items[1].state, 'done');
		assert.strictEqual(t.activeItem, 1, 'next in the order');
		// the next call works on item 3 and says item 1 is covered (one step, no work of its own for item 1)
		t.onResult(t.onCall('anyagent_get_ticket_data', { item: 3, why: 'Suggestions from the runs', verdict: 'met', done: { item: 1, evidence: 'the run log lists every operation' } }, 3), 'ok');
		const one = t.timeline.items[0];
		assert.strictEqual(one.state, 'done');
		assert.strictEqual(one.coveredBy, 2);
		assert.strictEqual(t.activeItem, 3);
		const g = groupedTimeline(t.timeline);
		assert.deepStrictEqual(g.map(x => [x.item.n, x.entries.length]), [[2, 3], [1, 1], [3, 1]]);
		assert.strictEqual(entryText(t.timeline, g[1].entries[0].e), 'Already covered by item 2: the run log lists every operation');
		// an item finished by a step of its own is its own work (never "covered")
		t.onResult(t.onCall('x', { item: 3, done: { item: 3, evidence: '3 suggestions' } }, 4), 'ok');
		assert.strictEqual(t.timeline.items[2].coveredBy, undefined);
		// a step naming a finished item goes to the item worked on now (none left: it stays with the item it names)
		const t2 = new IntentTracker(plan3());
		t2.onCall('x', { item: 2, done: { item: 2, evidence: 'e' } }, 1);
		t2.onCall('y', { item: 2 }, 2);
		assert.strictEqual(t2.timeline.entries.at(-1)!.item, 1);
		t2.finish('done', true);
		assert.deepStrictEqual(t2.timeline.items.map(i => i.state), ['answered', 'done', 'answered']);
		assert.strictEqual(t2.timeline.ended, true);
	});

	test('tracker: an unfinished run leaves open items "not finished"; a running step is failed', () => {
		const t = new IntentTracker(plan3());
		t.onCall('x', {}, 1);
		t.finish('timeout', false);
		assert.deepStrictEqual(t.timeline.items.map(i => i.state), ['open', 'open', 'open']);
		assert.ok(timelineText(t.timeline).includes('2. Read the run log [not finished]'));
		assert.strictEqual(t.timeline.entries[0].k === 'step' && t.timeline.entries[0].state, 'failed');
		// a conclusion written afterwards (from what was read) answers the item that was worked on only
		assert.deepStrictEqual(answeredByConclusion(t.timeline).items.map(i => i.state), ['open', 'answered', 'open']);
	});

	test('timeline: the order line (English / Chinese), the plain text, the step texts matched by tool, a saved timeline is read back', () => {
		const t = new IntentTracker(plan3());
		assert.strictEqual(orderLine(t.timeline), 'Order: 2 → 1 → 3, because the run log answers most of item 1');
		const zh = new IntentTracker(parseIntentPlan(JSON.stringify({ items: [{ title: '总结' }, { title: '建议' }], order: [2, 1], order_why: '建议决定总结重点' }), 'Q').plan);
		assert.strictEqual(orderLine(zh.timeline), 'Order: 2 → 1, because 建议决定总结重点');
		assert.strictEqual(orderLine(new IntentTracker(parseIntentPlan('{"items":[{"title":"x"}]}', 'Q').plan).timeline), undefined);
		t.onResult(t.onCall('anyagent_read_run_log', { why: 'Read the runs' }, 1), 'ok');
		const blocked = t.onCall('anyagent_read_file', { why: 'Again' }, 2);
		t.onResult(blocked, 'blocked');
		t.onCall('anyagent_read_file', { why: 'Other file' }, 3);
		const texts = stepCallTexts(t.timeline, [{ tool: 'anyagent_read_run_log', text: 'RUNLOG' }, { tool: 'anyagent_read_file', text: 'FILE-B' }], true);
		assert.deepStrictEqual([...texts.entries()], [[0, 'RUNLOG'], [2, 'FILE-B']], 'the step not run again has no block of its own');
		const text = timelineText(t.timeline);
		assert.ok(text.startsWith('I understood you want:\n1. Summarize what was done [not started] (done when: the runs are listed)'), text);
		assert.ok(text.includes('  - Step 1 (anyagent_read_run_log)\n      Reason: Read the runs'), text);
		assert.deepStrictEqual(readIntentTimeline(JSON.parse(JSON.stringify(t.snapshot()))), t.timeline);
		assert.strictEqual(readIntentTimeline({ v: 2 }), undefined);
	});

	test('re-plan request: the request word for word, the item and what was tried; the reply is JSON or plain text', () => {
		const t = new IntentTracker(plan3());
		t.onCall('anyagent_read_run_log', { why: 'See the errors' }, 1);
		t.onCall('anyagent_read_run_log', { verdict: 'not', verdictWhy: 'empty' }, 2);
		const req = buildReplanRequest('你帮我总结一下0116这张票做过的事情，问题是什么', t.timeline, 2, 'the last 2 steps did not meet their reason', 'Answer in Chinese (the user\'s language).');
		assert.ok(req.includes('你帮我总结一下0116这张票做过的事情，问题是什么'));
		assert.ok(req.includes('=== ITEM 2: Read the run log ==='));
		assert.ok(req.includes('- anyagent_read_run_log: See the errors -> ran, verdict not (empty)'));
		assert.ok(req.endsWith('Decide now (JSON only). Answer in Chinese (the user\'s language).'));
		assert.deepStrictEqual(parseReplan('{"decision":"answer","approach":"","why":"enough"}'), { answerNow: true, approach: '', why: 'enough' });
		assert.deepStrictEqual(parseReplan('Read the work log instead.'), { answerNow: false, approach: 'Read the work log instead.', why: '' });
		assert.strictEqual(parseReplan('').answerNow, true);
	});

	test('Agent Central: the plan call is a row in the answer\'s steps; the context of a follow-up question is short', () => {
		const p = new AgentCentralProgress(40, () => 1000, 0);
		const t = new IntentTracker(plan3());
		p.handle({ kind: 'intent', timeline: t.snapshot() });
		p.handle({ kind: 'intent', timeline: t.snapshot() });
		assert.strictEqual(p.rows.length, 1);
		assert.strictEqual(p.rows[0].label, 'Understood the request: 3 items');
		assert.match(p.rows[0].detail ?? '', /\nOrder: 2 -> 1 -> 3 \(the run log answers most of item 1\)$/);
		assert.strictEqual(intentContextOf([]), undefined);
		const ctx = intentContextOf([{ role: 'user', text: 'a' }, { role: 'assistant', text: 'x'.repeat(900) }]);
		assert.ok(ctx!.startsWith('User: a\nAI: xxx') && ctx!.endsWith('...') && ctx!.length < 530);
	});

	// ----- the loop engine -----

	const own: IAgentLoopProvider = { providerId: 'custom-openai', model: 'qwen3-coder', apiKey: 'sk-test-secret-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
	const tools = [{ name: 'anyagent_read_run_log', description: 'read', inputSchema: { type: 'object', properties: { ticket: { type: 'string' } } } }];
	const req = (over: Partial<IAgentLoopRequest> = {}): IAgentLoopRequest => ({ provider: own, systemPrompt: 'SYS', userMessage: 'Q', tools, effort: 'default' as AgentEffort, maxSteps: 30, ...over });
	const msgs = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]);
	const call = (args: Record<string, unknown>): ScriptedReply => ({ tools: [{ name: 'anyagent_read_run_log', args }] });

	test('engine: the plan call has no tools; the task carries the plan; tools carry the fields; they are taken out before the tool runs', async () => {
		const ran: IAgentToolCall[] = [];
		const timelines: number[] = [];
		const transport = new FakeLlmTransport([
			call({ ticket: 'DEMOW-0116', plan_item: 2, step_why: 'See the errors' }),
			call({ ticket: 'DEMOW-0116', plan_item: 2, step_why: 'Older runs', last_result: 'met: 2 errors', item_done: '2: 2 runs failed' }),
			call({ ticket: 'DEMOW-0116', plan_item: 3, step_why: 'Suggestions from the runs', last_result: 'met', item_done: '1: the log lists them' }),
			{ text: 'Conclusion.\n1. ...\n2. ...\n3. ...' }
		], { plan: () => ({ text: PLAN3, usage: { input: 300, output: 40 } }), stepFields: 'fill' });
		const result = await runAgentLoop(transport, req({ intent: { request: 'Q' }, languageRule: 'Answer in English (the user\'s language).' }), {
			invokeTool: async c => { ran.push(c); return { text: '{"runs":2}' }; },
			onEvent: e => { if (e.kind === 'intent') { timelines.push(e.timeline.entries.length); } }
		}, CancellationToken.None);
		assert.strictEqual(transport.planRequests.length, 1);
		const plan = transport.planRequests[0];
		assert.strictEqual(plan.body.tools, undefined, 'the plan call has no tools (cheap)');
		assert.match(String(msgs(plan).at(-1)!.content), /=== THE REQUEST ===\nQ\n\nList the items now \(JSON only\)\. Answer in English/);
		const first = transport.requests[0];
		assert.match(String(msgs(first).at(-1)!.content), /^Q\n\n=== YOUR PLAN .*\n1\. Summarize what was done \(done when: the runs are listed\)\n2\. Read the run log.*\nOrder: 2 → 1 → 3/s);
		const schema = (first.body.tools as { function: { parameters: { properties: Record<string, unknown> } } }[])[0].function.parameters;
		assert.deepStrictEqual(Object.keys(schema.properties), ['ticket', 'plan_item', 'step_why', 'step_expect', 'last_result', 'last_progress', 'last_decision', 'item_done']);
		assert.deepStrictEqual(ran.map(c => c.args), [{ ticket: 'DEMOW-0116' }, { ticket: 'DEMOW-0116' }, { ticket: 'DEMOW-0116' }], 'the tool never sees the fields');
		// the short plan status goes with the results (a 3-item plan)
		const second = transport.requests[1];
		assert.match(String(msgs(second).at(-1)!.content), /\[PLAN: 2 working · 1 active|\[PLAN: 2 working · 1 open · 3 open\./);
		assert.strictEqual(result.usageByModel?.['qwen3-coder']?.input !== undefined && result.usage.input > 300, true, 'the plan call counts');
		const t = result.intent!;
		assert.deepStrictEqual(t.items.map(i => i.state), ['done', 'done', 'answered']);
		assert.strictEqual(t.items[0].coveredBy, 2);
		assert.strictEqual(t.items[2].coveredBy, undefined);
		assert.strictEqual(t.ended, true);
		assert.ok(timelines.length >= 7, 'the timeline is sent as it changes');
	});

	test('engine: 2 "not" verdicts in a row re-plan (request word for word, tools off); the new approach goes to the model', async () => {
		const transport = new FakeLlmTransport([
			call({ plan_item: 2, step_why: 'Read the newest run' }),
			call({ plan_item: 2, step_why: 'Read an older run', last_result: 'not: no errors in it' }),
			call({ plan_item: 2, step_why: 'Read the oldest run', last_result: 'not: empty' }),
			{ text: 'Done.' }
		], { plan: r => isPlanRequest(r) ? { text: PLAN3 } : { text: '{"decision":"new_approach","approach":"Read the work log","why":"the runs have no errors"}' }, stepFields: 'fill' });
		const result = await runAgentLoop(transport, req({ intent: { request: '你帮我总结一下0116这张票做过的事情' }, languageRule: 'Answer in Chinese (the user\'s language).' }), { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		const replans = transport.planRequests.filter(isReplanRequest);
		assert.strictEqual(replans.length, 1);
		assert.ok(String(msgs(replans[0]).at(-1)!.content).includes('你帮我总结一下0116这张票做过的事情'), 'anchored to the request');
		assert.strictEqual(replans[0].body.tools, undefined);
		const after = transport.requests[3];
		// the plan change, then the short plan status: one note after the results (the results stay as the tools gave them)
		const note = String(msgs(after).at(-1)!.content);
		assert.ok(note.startsWith('PLAN CHANGE for item 2 (Read the run log): the last steps did not work. New approach: Read the work log Why: the runs have no errors Do not repeat what was tried. Answer in Chinese (the user\'s language).\n\n[PLAN: 2 working'), note);
		assert.ok(msgs(after).filter(m => m.role === 'tool').every(m => String(m.content) === 'ok'), 'tool results unchanged');
		const e = result.intent!.entries.find(x => x.k === 'replan')!;
		assert.strictEqual(entryText(result.intent!, e), 'Changed approach: Read the work log, because the runs have no errors');
	});

	test('engine: the re-plan cap: after 2 re-plans the item is "could not finish" (no third call) and the run moves on', async () => {
		let n = 0;
		const transport = new FakeLlmTransport(() => ++n <= 7 ? call({ plan_item: 2, step_why: `Try ${n}`, ...(n > 1 ? { last_result: 'not: nothing' } : {}) }) : n === 8 ? call({ plan_item: 1, step_why: 'Next item', last_result: 'not' }) : { text: 'Answer.' }, { plan: r => isPlanRequest(r) ? { text: PLAN3 } : { text: '{"decision":"new_approach","approach":"Another way","why":"w"}' }, stepFields: 'fill' });
		const result = await runAgentLoop(transport, req({ intent: { request: 'Q' } }), { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
		assert.strictEqual(transport.planRequests.filter(isReplanRequest).length, MAX_REPLANS_PER_ITEM);
		const t = result.intent!;
		assert.strictEqual(t.items[1].state, 'failed');
		assert.ok(t.entries.some(e => e.k === 'replan' && e.capped));
		assert.ok(transport.requests.some(r => /^PLAN CHANGE: item 2 \(Read the run log\) could not be finished after 2 changes of approach\..* Go on with item 1\./.test(String(msgs(r).at(-1)!.content))));
		assert.ok(t.entries.some(e => e.k === 'step' && e.item === 1), 'the run moved on to item 1');
		assert.strictEqual(result.stopReason, 'done');
	});

	test('engine (UI-190 gate): calls without the parts are sent back twice, then run with the parts filled in code; a failed plan call makes one item', async () => {
		const ran: string[] = [];
		const transport = new FakeLlmTransport([call({ ticket: 'A' }), call({ ticket: 'A' }), call({ ticket: 'A' }), { text: 'ok' }], { plan: () => ({ status: 500, error: 'plan down' }) });
		const result = await runAgentLoop(transport, req({ intent: { request: 'Summarize the runs' } }), { invokeTool: async c => { ran.push(String(c.args.ticket)); return { text: 'r' }; } }, CancellationToken.None);
		assert.deepStrictEqual(ran, ['A'], 'only the third try ran');
		const t = result.intent!;
		assert.strictEqual(t.items.length, 1);
		assert.match(t.planNote ?? '', /^The plan call failed, so the request is one item\.\n\nOriginal error: .*plan down/s);
		assert.strictEqual(t.entries.length, 1);
		const e = t.entries[0] as IIntentStepEntry;
		assert.deepStrictEqual([e.why, e.auto, e.state], [undefined, ['why', 'expect', 'check', 'progress'], 'ok'], 'the answer gave no [eval]: the last check and progress are filled too');
		assert.strictEqual(entryText(t, e), 'Read the run log of A (auto)');
		assert.deepStrictEqual(t.gate, { rejected: 2, complied: 0, capped: 1 });
		const toolMsgs = msgs(transport.requests[1]).filter(m => m.role === 'tool');
		assert.strictEqual(String(toolMsgs.at(-1)!.content), 'Not run: add step_why, step_expect, then send the same call again.');
		assert.strictEqual(result.stopReason, 'done');
	});

	test('engine: a call run with parts filled in code gets a one-line reminder after its results; tool results stay JSON', async () => {
		const transport = new FakeLlmTransport([call({ ticket: 'A' }), call({ ticket: 'A' }), call({ ticket: 'A' }), { text: 'ok' }], { plan: () => ({ text: '{"items":[{"title":"Summarize the runs","done_when":"listed"}]}' }) });
		await runAgentLoop(transport, req({ intent: { request: 'Q' } }), { invokeTool: async c => ({ text: JSON.stringify({ ticket: c.args.ticket }) }) }, CancellationToken.None);
		const REMIND = 'Working on item 1: Summarize the runs. Fill plan_item/step_why/step_expect/last_result/last_progress/last_decision on every tool call.';
		assert.ok(String(msgs(transport.requests[3]).at(-1)!.content).endsWith(REMIND));
		for (const r of transport.requests) {
			for (const m of msgs(r).filter(x => x.role === 'tool')) {
				if (!String(m.content).startsWith('Not run:')) {
					JSON.parse(String(m.content));
				}
			}
		}
	});

	test('CI-214: an answer sent back to work with tools (the reference check) tells the model to keep filling the step fields; other retries stay as they are', async () => {
		const transport = new FakeLlmTransport([{ text: 'first answer' }, call({ ticket: 'A' }), { text: 'second answer' }], { plan: () => ({ text: '{"items":[{"title":"Summarize the runs","done_when":"listed"}]}' }), stepFields: 'fill' });
		let answers = 0;
		await runAgentLoop(transport, req({ intent: { request: 'Q' } }), { invokeTool: async () => ({ text: 'r' }), onAnswer: () => ++answers === 1 ? { retry: 'A check of the project map found code references ...', backToTools: true } : undefined }, CancellationToken.None);
		const sentBack = transport.requests.map(r => String(msgs(r).at(-1)!.content)).find(t => t.startsWith('A check of the project map'));
		assert.strictEqual(sentBack, 'A check of the project map found code references ...\n\nWorking on item 1: Summarize the runs. Fill plan_item/step_why/step_expect/last_result/last_progress/last_decision on every tool call.');
		// another retry (e.g. the completion check's correction) is sent as it is
		const t2 = new FakeLlmTransport([{ text: 'first answer' }, { text: 'second answer' }], { plan: () => ({ text: '{"items":[{"title":"Summarize the runs","done_when":"listed"}]}' }) });
		let n2 = 0;
		await runAgentLoop(t2, req({ intent: { request: 'Q' } }), { invokeTool: async () => ({ text: 'r' }), onAnswer: () => ++n2 === 1 ? { retry: 'Correct your final answer.' } : undefined }, CancellationToken.None);
		assert.ok(t2.requests.some(r => String(msgs(r).at(-1)!.content) === 'Correct your final answer.'));
	});

	test('tracker: last_result goes to the newest step of an earlier turn of the item it names; calls of one turn share one verdict', () => {
		const t = new IntentTracker(plan3());
		t.onCall('a', { item: 2, why: 'A' }, 1);
		t.onCall('b', { item: 1, why: 'B' }, 1);
		// step 2: three calls; the first judges item 2's step; the others (same verdict) change nothing
		t.onCall('c', { item: 2, why: 'C', verdict: 'met', verdictWhy: 'A had it' }, 2);
		t.onCall('d', { item: 2, why: 'D', verdict: 'not', verdictWhy: 'again' }, 2);
		const [a, b, c2] = t.timeline.entries as Extract<IIntentEntry, { k: 'step' }>[];
		assert.strictEqual(a.verdict, 'met');
		assert.strictEqual(a.verdictWhy, 'A had it');
		assert.strictEqual(b.verdict, undefined, 'item 1\'s step is not judged by an item 2 verdict');
		assert.strictEqual(c2.verdict, undefined, 'a call of the same turn is never judged (its result was not read yet)');
		// no item named: the newest earlier step
		t.onCall('e', { verdict: 'partly' }, 3);
		assert.strictEqual((t.timeline.entries[3] as { verdict?: string }).verdict, 'partly');
	});

	// ----- the AI Agent card -----

	test('AI Agent card: the same mechanism with the Goal as the request; the timeline is saved with the run', async () => {
		const cred: IAgentCredential = { id: 'c1', name: 'Own', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['qwen3-coder'] };
		const transport = new FakeLlmTransport([
			{ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'DEMOW-0116', plan_item: 1, step_why: '读这张票的运行记录', step_expect: '运行记录' } }] },
			{ text: '结论：读取器可以工作。' }
		], { plan: () => ({ text: JSON.stringify({ items: [{ title: '判断读取器是否可用', done_when: '有运行结果' }] }) }) });
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'qwen3-coder', credentialId: 'c1' }), getApiKey: async () => 'k' } as unknown as IAgentCredentialService,
			transport,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { ticket_id: { type: 'string' } } } }),
				invokeTool: async (inv): Promise<IToolResult> => ({ content: [{ kind: 'text', value: JSON.stringify({ success: true, got: inv.parameters }) }] })
			},
			resolveTicketFolder: async () => undefined
		}, {
			config: effectiveAiAgentConfig({}, { agentTools: ['tickets.read'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'qwen3-coder' }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/DEMOW-0116#agent-${Math.random()}`,
			ticket: { id: 'DEMOW-0116', title: 'Reader', path: '/DEMOW-0116', folder: '/ws/DEMOW-0116' },
			workspace: { folder: '/ws', code: 'DEMOW' },
			goal: '判断这个读取器能不能用',
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None
		});
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.ok(String(msgs(transport.planRequests[0]).at(-1)!.content).includes('判断这个读取器能不能用'));
		const t = record.intent!;
		assert.strictEqual(t.zh, undefined, 'CI-232: the frame is always English; no language flag is saved');
		assert.deepStrictEqual(t.items.map(i => [i.title, i.state]), [['判断读取器是否可用', 'answered']]);
		assert.strictEqual(entryText(t, t.entries[0]), '读这张票的运行记录');
		const traced = record.trace.find(x => x.kind === 'tool');
		assert.ok(traced && !traced.args!.includes('plan_item'), 'the trace has the call without the fields');
	});
});
