/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { describeLimitsRecord, floorAiAgentCardValue, floorAiSetAgentLimits, ILimitsRecord, NO_LIMITS_REASON, pickAiAgentConfig, userAskedForLimit } from '../../common/aiAgentConfig.js';
import { applyWorkflowEdits, WORKFLOW_BUILD_GUIDE } from '../../../workflowsManager/common/workflowAiCanvas.js';
import { checkRunnableCardValue } from '../../../customModules/common/ticketCardValues.js';

/*
 * CI-176 (ANYAG-0781): the limits an AI sets on an AI Agent card count only when the user's words (user_said) ask for
 * them; the card says what happened. CI-191: without them steps and tokens have no limit. AI-18: and the card stores no
 * time limit, so that the built-in rule counts (none on the user's own server, 2 hours on a paid model).
 */
suite('CI-176 AI Agent limits an AI sets need the words of the user', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let n = 0;
	const newId = (p: string) => `${p}_${++n}`;
	const base = () => ({ nodes: [{ id: 'start', type: 'circle', label: 'Start', x: 0, y: 0, width: 64, height: 64 }, { id: 'sys', type: 'rect', label: '系统测试', x: 0, y: 200, width: 200, height: 120, pipeline: [] }], links: [{ id: 'l1', from: 'start', to: 'sys' }] });
	const comp = (data: { nodes: Record<string, unknown>[] }, k = 0) => (data.nodes.find(x => x.id === 'sys')!.pipeline as { component: Record<string, unknown> }[])[k].component;
	const lineOf = (c: Record<string, unknown>) => describeLimitsRecord(pickAiAgentConfig(c).limitsSetBy, k => c[k] as number | undefined);

	test('the user\'s words ask for a lower limit', () => {
		assert.strictEqual(userAskedForLimit('limit it to 30 steps', 'agentMaxSteps', 30), true);
		assert.strictEqual(userAskedForLimit('limit it to 300 steps', 'agentMaxSteps', 30), false);
		assert.strictEqual(userAskedForLimit('give it 4 minutes at most', 'agentTimeLimitSec', 240), true);
		assert.strictEqual(userAskedForLimit('最多 4 分钟', 'agentTimeLimitSec', 240), true);
		assert.strictEqual(userAskedForLimit('14 minutes', 'agentTimeLimitSec', 240), false);
		assert.strictEqual(userAskedForLimit('use 300k tokens', 'agentMaxTokens', 300000), true);
		assert.strictEqual(userAskedForLimit('use 300,000 tokens', 'agentMaxTokens', 300000), true);
		assert.strictEqual(userAskedForLimit('30万 token', 'agentMaxTokens', 300000), true);
		assert.strictEqual(userAskedForLimit('', 'agentMaxSteps', 30), false);
		assert.strictEqual(userAskedForLimit(undefined, 'agentMaxSteps', 30), false);
	});

	test('floorAiSetAgentLimits: a limit nobody asked for is not used, also a high one; the user\'s and unchanged ones are kept', () => {
		const t: Record<string, unknown> = { agentMaxSteps: 30, agentTimeLimitSec: 240, agentMaxTokens: 1000000, shellTimeoutSec: 5 };
		const r = floorAiSetAgentLimits(t, Object.keys(t));
		assert.deepStrictEqual(t, { agentMaxSteps: 0, agentMaxTokens: 0, shellTimeoutSec: 5 });
		assert.deepStrictEqual(r.adjusted.map(a => [a.field, a.asked, a.now]), [['agentMaxSteps', 30, 0], ['agentTimeLimitSec', 240, 7200], ['agentMaxTokens', 1000000, 0]]);
		assert.deepStrictEqual(r.leftOut, ['agentTimeLimitSec']);
		assert.match(r.adjusted[0].why, /steps and tokens have no limit unless the user asks for one \(to keep 30, give user_said quoting the user\)/);
		assert.match(r.adjusted[1].why, /the user did not ask for one: none is stored, so a run has none on the user's own server and 2 hours on a paid model \(to set it, give user_said quoting the user\)/);
		// CI-191: no time limit (0) only with the user's words; no step / token limit is always fine
		const t5: Record<string, unknown> = { agentTimeLimitSec: 0, agentMaxSteps: 0, agentMaxTokens: 0 };
		assert.deepStrictEqual(floorAiSetAgentLimits(t5, Object.keys(t5)).adjusted.map(a => [a.field, a.asked, a.now]), [['agentTimeLimitSec', 0, 7200]]);
		assert.deepStrictEqual(t5, { agentMaxSteps: 0, agentMaxTokens: 0 });
		const t6: Record<string, unknown> = { agentTimeLimitSec: 0 };
		assert.deepStrictEqual(floorAiSetAgentLimits(t6, ['agentTimeLimitSec'], { userSaid: '不限时间，跑完为止' }), { adjusted: [], userAsked: ['agentTimeLimitSec'], leftOut: [] });
		assert.strictEqual(t6.agentTimeLimitSec, 0);
		assert.strictEqual(userAskedForLimit('run it with no time limit', 'agentTimeLimitSec', 0), true);
		// CI-196: "no limit" is not looked up in a word list: the calling AI judged the quoted words; without words, no
		assert.strictEqual(userAskedForLimit('lass es laufen bis es fertig ist', 'agentTimeLimitSec', 0), true);
		assert.strictEqual(userAskedForLimit('', 'agentTimeLimitSec', 0), false);
		// also a high one is a limit nobody asked for; the card keeps the one it had
		const t7: Record<string, unknown> = { agentTimeLimitSec: 36000 };
		assert.deepStrictEqual([floorAiSetAgentLimits(t7, ['agentTimeLimitSec']).leftOut, t7], [['agentTimeLimitSec'], {}]);
		const t8: Record<string, unknown> = { agentTimeLimitSec: 36000 };
		const kept = floorAiSetAgentLimits(t8, ['agentTimeLimitSec'], { before: { agentTimeLimitSec: 900 } });
		assert.deepStrictEqual([t8, kept.adjusted[0].now, /the card keeps the one it had/.test(kept.adjusted[0].why)], [{ agentTimeLimitSec: 900 }, 900, true]);
		const t2: Record<string, unknown> = { agentMaxSteps: 30 };
		assert.deepStrictEqual(floorAiSetAgentLimits(t2, ['agentMaxSteps'], { userSaid: 'only 30 steps please' }), { adjusted: [], userAsked: ['agentMaxSteps'], leftOut: [] });
		assert.strictEqual(t2.agentMaxSteps, 30);
		// a value sent again unchanged (a person's own 30) is not lowered by the AI
		const t3: Record<string, unknown> = { agentMaxSteps: 30 };
		assert.deepStrictEqual(floorAiSetAgentLimits(t3, ['agentMaxSteps'], { before: { agentMaxSteps: 30 } }).adjusted, []);
		assert.strictEqual(t3.agentMaxSteps, 30);
		// {variables} are left alone
		const t4: Record<string, unknown> = { agentMaxSteps: '{steps}' };
		assert.deepStrictEqual(floorAiSetAgentLimits(t4, ['agentMaxSteps']).adjusted, []);
	});

	test('anyagent_edit_workflow: 30 / 240 / 1000000 without a reason is stored as no limit / nothing / no limit and reported', () => {
		const r = applyWorkflowEdits(base(), [{ op: 'add_card', node: 'sys', type: 'ai_agent', title: 'AI Agent 执行系统测试', settings: { agentGoal: 'Run the system tests and report.', agentMaxSteps: 30, agentTimeLimitSec: 240, agentMaxTokens: 1000000 } }], { newId });
		assert.ok(r.ok, r.error);
		const c = comp(r.data!);
		assert.deepStrictEqual([c.agentMaxSteps, Object.keys(c).includes('agentTimeLimitSec'), c.agentMaxTokens], [0, false, 0]);
		assert.deepStrictEqual(r.limitsAdjusted!.map(a => [a.node, a.card, a.field, a.asked, a.now]), [['sys', 'AI Agent 执行系统测试', 'agentMaxSteps', 30, 0], ['sys', 'AI Agent 执行系统测试', 'agentTimeLimitSec', 240, 7200], ['sys', 'AI Agent 执行系统测试', 'agentMaxTokens', 1000000, 0]]);
		assert.deepStrictEqual(r.limitsSet!.map(l => [l.values, l.because]), [[{ agentMaxSteps: 0, agentMaxTokens: 0 }, NO_LIMITS_REASON]]);
		const rec = pickAiAgentConfig(c).limitsSetBy!;
		assert.deepStrictEqual(rec.adjusted, [{ field: 'agentMaxSteps', asked: 30, now: 0 }, { field: 'agentMaxTokens', asked: 1000000, now: 0 }]);
		assert.strictEqual(lineOf(c), 'The AI that built this workflow asked for less (30 steps, 1000000 tokens) without the user asking for it, so the defaults were kept: no step limit, no token limit.');
		// the same in add_node
		const r2 = applyWorkflowEdits(base(), [{ op: 'add_node', id: 'n2', title: 'Two', cards: [{ type: 'ai_agent', title: 'A', settings: { agentGoal: 'x', agentMaxSteps: 10 }, limits_reason: 'small job' }] }], { newId });
		assert.ok(r2.ok, r2.error);
		const c2 = (r2.data!.nodes.find(x => x.id === 'n2')!.pipeline as { component: Record<string, unknown> }[])[0].component;
		assert.strictEqual(c2.agentMaxSteps, 0);
		assert.strictEqual(describeLimitsRecord(pickAiAgentConfig(c2).limitsSetBy, k => c2[k] as number | undefined), 'The AI that built this workflow asked for less (10 steps) without the user asking for it, so the defaults were kept: no step limit.');
	});

	test('anyagent_edit_workflow: a time limit with a reason but without the user\'s words is not stored, and the card has no record of it', () => {
		const r = applyWorkflowEdits(base(), [{ op: 'add_card', node: 'sys', type: 'ai_agent', title: 'Tester', settings: { agentGoal: 'Run the tests.', agentMaxSteps: 80, agentTimeLimitSec: 1800 }, limits_reason: '20 test files x 3 tool calls = 60 steps, so 80; the test run takes about 20 min, so 1800 s' }], { newId });
		assert.ok(r.ok, r.error);
		const c = comp(r.data!);
		assert.deepStrictEqual([c.agentMaxSteps, c.agentTimeLimitSec], [0, undefined]);
		assert.deepStrictEqual(r.limitsAdjusted!.map(a => [a.field, a.asked, a.now]), [['agentMaxSteps', 80, 0], ['agentTimeLimitSec', 1800, 7200]]);
		assert.strictEqual(lineOf(c), 'The AI that built this workflow asked for less (80 steps) without the user asking for it, so the defaults were kept: no step limit.');
		// only a time: the AI hears of it, the card holds nothing
		const r2 = applyWorkflowEdits(base(), [{ op: 'add_card', node: 'sys', type: 'ai_agent', title: 'T2', settings: { agentGoal: 'x', agentTimeLimitSec: 3600 } }], { newId });
		assert.deepStrictEqual([comp(r2.data!).agentTimeLimitSec, comp(r2.data!).limitsSetBy, r2.limitsSet], [undefined, undefined, undefined]);
		assert.deepStrictEqual(r2.limitsAdjusted!.map(a => [a.field, a.asked]), [['agentTimeLimitSec', 3600]]);
	});

	test('anyagent_edit_workflow: a lower limit the user asked for (user_said) is kept', () => {
		const r = applyWorkflowEdits(base(), [{ op: 'add_card', node: 'sys', type: 'ai_agent', title: 'Quick', settings: { agentGoal: 'x', agentMaxSteps: 30, agentTimeLimitSec: 240 }, user_said: '这个卡片最多 30 步，4 分钟就够了' }], { newId });
		assert.ok(r.ok, r.error);
		const c = comp(r.data!);
		assert.deepStrictEqual([c.agentMaxSteps, c.agentTimeLimitSec], [30, 240]);
		assert.strictEqual(r.limitsAdjusted, undefined);
		assert.strictEqual(lineOf(c), 'Limits set by the AI that built this workflow: 30 steps, 240 s - the user said "这个卡片最多 30 步，4 分钟就够了".');
		// user_said that names only the steps: the time is not stored
		const r2 = applyWorkflowEdits(base(), [{ op: 'add_card', node: 'sys', type: 'ai_agent', title: 'Q2', settings: { agentGoal: 'x', agentMaxSteps: 30, agentTimeLimitSec: 240 }, user_said: 'at most 30 steps' }], { newId });
		assert.deepStrictEqual([comp(r2.data!).agentMaxSteps, comp(r2.data!).agentTimeLimitSec], [30, undefined]);
		assert.deepStrictEqual(r2.limitsAdjusted!.map(a => a.field), ['agentTimeLimitSec']);
	});

	test('anyagent_edit_workflow update_card: a limit the AI thought of is not used; the card\'s own value stays', () => {
		const r = applyWorkflowEdits(base(), [{ op: 'add_card', node: 'sys', type: 'ai_agent', title: 'C', settings: { agentGoal: 'x' } }], { newId });
		const data = r.data!;
		comp(data).agentMaxSteps = 25; // a person set 25 on the card
		const r2 = applyWorkflowEdits(data, [{ op: 'update_card', node: 'sys', card: 'C', settings: { agentMaxSteps: 25, agentTimeLimitSec: 300 } }], { newId });
		assert.ok(r2.ok, r2.error);
		assert.deepStrictEqual([comp(r2.data!).agentMaxSteps, comp(r2.data!).agentTimeLimitSec], [25, undefined]);
		assert.deepStrictEqual(r2.limitsAdjusted!.map(a => a.field), ['agentTimeLimitSec']);
		comp(data).agentTimeLimitSec = 600; // a person set 10 minutes: the AI's 300 is not used, and the record does not call the 600 the AI's
		const own = applyWorkflowEdits(data, [{ op: 'update_card', node: 'sys', card: 'C', settings: { agentTimeLimitSec: 300 } }], { newId });
		assert.deepStrictEqual([comp(own.data!).agentTimeLimitSec, comp(own.data!).limitsSetBy], [600, undefined]);
		// other card types are not floored (their timeouts have other defaults)
		const r3 = applyWorkflowEdits(base(), [{ op: 'add_card', node: 'sys', type: 'shell', title: 'Sh', settings: { shellScript: 'ls', shellTimeoutSec: 30 } }], { newId });
		assert.strictEqual(comp(r3.data!).shellTimeoutSec, 30);
	});

	test('ticket values (anyagent_create_ticket / anyagent_update_ticket): same floor, user_said and limits_reason are not stored', () => {
		const a = floorAiAgentCardValue({ agentGoal: 'x', agentMaxSteps: 30, agentMaxTokens: 1000000 }, undefined);
		const v = a.value as Record<string, unknown>;
		assert.deepStrictEqual([v.agentMaxSteps, v.agentMaxTokens], [0, 0]);
		assert.deepStrictEqual(a.adjusted.map(x => [x.field, x.asked, x.now]), [['agentMaxSteps', 30, 0], ['agentMaxTokens', 1000000, 0]]);
		assert.match(a.adjusted[0].why, /add "user_said" with the user's words to the card value/);
		assert.strictEqual((v.limitsSetBy as ILimitsRecord).because, NO_LIMITS_REASON);
		assert.doesNotThrow(() => checkRunnableCardValue('ai_agent', a.value, 'Card'));
		// JSON text, with the user's words: kept, stripped, still text
		const b = floorAiAgentCardValue(JSON.stringify({ agentGoal: 'x', agentMaxSteps: 30, user_said: 'only 30 steps', limits_reason: 'quick check' }), undefined);
		assert.strictEqual(typeof b.value, 'string');
		const bv = JSON.parse(b.value as string);
		assert.strictEqual(bv.agentMaxSteps, 30);
		assert.strictEqual(bv.user_said, undefined);
		assert.strictEqual(bv.limits_reason, undefined);
		assert.strictEqual(bv.limitsSetBy.because, 'quick check');
		assert.deepStrictEqual(b.adjusted, []);
		// the stored value sent again unchanged: nothing recorded
		const c = floorAiAgentCardValue({ agentGoal: 'y', agentMaxSteps: 20 }, JSON.stringify({ agentGoal: 'x', agentMaxSteps: 20 }));
		assert.deepStrictEqual(c.value, { agentGoal: 'y', agentMaxSteps: 20 });
		// a time nobody asked for: not stored, and no record when it was the only limit; the user's own stays
		const time = floorAiAgentCardValue({ agentGoal: 'x', agentTimeLimitSec: 900 }, undefined);
		assert.deepStrictEqual([time.value, time.adjusted.length], [{ agentGoal: 'x' }, 1]);
		assert.deepStrictEqual(floorAiAgentCardValue({ agentGoal: 'x', agentTimeLimitSec: 900 }, { agentTimeLimitSec: 600 }).value, { agentGoal: 'x', agentTimeLimitSec: 600 });
		// no limits: unchanged (the same object)
		const plain = { agentGoal: 'z' };
		assert.strictEqual(floorAiAgentCardValue(plain, undefined).value, plain);
	});

	test('UI-183: a negative limit is not turned into "no limit": the value check refuses it with the allowed values', () => {
		const floored = floorAiAgentCardValue({ agentGoal: 'x', agentMaxSteps: -5 }, undefined);
		assert.deepStrictEqual(floored.adjusted, []);
		assert.strictEqual((floored.value as Record<string, unknown>).agentMaxSteps, -5);
		assert.throws(() => checkRunnableCardValue('ai_agent', floored.value, 'Agent'), /'agentMaxSteps' must be 0 \(no limit\) or at least 1/);
	});

	test('the build guide leaves the limits of an AI Agent card out (on demand, not always sent)', () => {
		assert.match(WORKFLOW_BUILD_GUIDE, /on AI Agent cards leave agentTimeLimitSec, agentMaxSteps and agentMaxTokens out/);
		assert.match(WORKFLOW_BUILD_GUIDE, /Set one only with user_said quoting the user/);
	});
});
