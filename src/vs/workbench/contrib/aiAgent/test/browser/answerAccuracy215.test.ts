/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { accuracyCheckMessage, ChangeEvidence, checkAnswerAccuracy, ESTIMATE_RULE, EVIDENCE_RULE, findEstimateMismatches, findUnprovenDoneClaims, formatSeconds, judgeEstimate, modelIdentityLine, parseEstimate, withLineAfterFirst } from '../../common/answerAccuracy.js';
import { buildAiAgentSystemPrompt } from '../../browser/aiAgentCardRunner.js';
import { effectiveAiAgentConfig, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { AGENT_CENTRAL_ANSWER_RULE, intentContextOf } from '../../../centeredChat/common/agentCentralConclusion.js';
import { centralCheckContext } from '../../../centeredChat/common/agentCentralCompletionCheck.js';
import { AGENT_CENTRAL_SUMMARY_TURN_ACK, AGENT_CENTRAL_SUMMARY_TURN_INTRO, buildHistoryWithSummary } from '../../../centeredChat/common/agentCentralCompression.js';
import { createCentralAccuracyCheck } from '../../../centeredChat/common/agentCentralAnswerAccuracy.js';

// the commit of the real case (DEMOW-0116): 7 files, componentPalette.ts is not one of them
const GIT_SHOW = [
	'commit a47b8a3f90a1b2c3d4e5f60718293a4b5c6d7e8f',
	'Author: A <a@b.c>',
	'',
	'    feat: palette',
	'',
	' src/vs/workbench/contrib/customModules/browser/customModuleSchemaEditor.ts | 40 +++++---',
	' src/vs/workbench/contrib/customModules/common/templateYaml.ts              | 12 +-',
	' src/vs/workbench/contrib/aiAgent/common/componentTools.ts                  |  8 +-',
	' src/vs/workbench/contrib/aiAgent/common/aiAgentConfig.ts                   |  4 +-',
	' src/vs/workbench/contrib/aiAgent/browser/aiAgentCardRunner.ts              |  6 +-',
	' docs/design.md                                                             | 30 ++++',
	' package.json                                                               |  2 +-',
	' 7 files changed, 71 insertions(+), 31 deletions(-)'
].join('\n');

// allow-any-unicode-next-line
const TABLE = `已提交的文件：

| 文件 | 状态 |
|---|---|
| customModuleSchemaEditor.ts | ✅ 完成 |
| componentPalette.ts | ✅ 完成 |
| templateYaml.ts | ✅ 已提交 |`;

suite('CI-215 answer accuracy', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('model identity line: model, key, own server; after the first line of a prompt', () => {
		const own = modelIdentityLine({ model: 'gpu-llm', keyName: 'GPU box', providerId: 'custom-openai', ownServer: true });
		// CI-271: who are you = AnyAgent's assistant; the model name only when asked; the key, server and cost never unasked
		assert.match(own, /^Who you are: .*you are AnyAgent's AI assistant.*do not name a model\. Only when asked which model you are: the model name set here is "gpu-llm"; never claim another version\./);
		assert.ok(own.endsWith('Setup (key "GPU box"; it runs on the user\'s own server, no per-token cost): never bring it up yourself, use it only when the user asks about the key, the server or the cost.'));
		assert.ok(!own.includes('custom-openai') && !own.includes('\n'));
		const auto = modelIdentityLine({ model: 'qwen4-max', providerId: 'aliyun', auto: true });
		assert.ok(auto.includes('"qwen4-max"') && auto.includes('Setup (the model was chosen automatically; provider aliyun)'));
		assert.ok(!/own server/.test(auto));
		assert.ok(!modelIdentityLine({ model: 'm' }).includes('Setup'));
		assert.strictEqual(withLineAfterFirst('A\nB', 'X'), 'A\nX\nB');
		assert.strictEqual(withLineAfterFirst('A', 'X'), 'A\nX');
	});

	test('the AI Agent card prompt has the identity line second and the evidence / estimate rules', () => {
		const config = effectiveAiAgentConfig(pickAiAgentConfig({ agentGoal: 'g' }), {});
		const id = modelIdentityLine({ model: 'gpu-llm', keyName: 'GPU', providerId: 'custom-openai', ownServer: true });
		const prompt = buildAiAgentSystemPrompt({ config, cardLabel: 'Agent', instructions: '' }, ['anyagent_get_ticket_data'], undefined, undefined, id);
		const parts = prompt.split('\n\n');
		assert.ok(parts[0].startsWith('You are an AI Agent card in AnyAgent.'));
		assert.strictEqual(parts[1], id);
		assert.ok(prompt.includes(EVIDENCE_RULE) && prompt.includes(ESTIMATE_RULE));
		assert.ok(!buildAiAgentSystemPrompt({ config, cardLabel: 'Agent', instructions: '' }, []).includes('gpu-llm'));
	});

	test('Agent Central answer rules: evidence, estimates with arithmetic, earlier messages from the summary', () => {
		assert.ok(AGENT_CENTRAL_ANSWER_RULE.includes(`5. ${EVIDENCE_RULE}`));
		assert.ok(AGENT_CENTRAL_ANSWER_RULE.includes(`6. ${ESTIMATE_RULE}`));
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /7\. A question about earlier messages: cover them from the summary of the earlier messages/);
		// allow-any-unicode-next-line
		assert.match(EVIDENCE_RULE, /未核实 \/ not verified/);
		assert.match(ESTIMATE_RULE, /show the arithmetic/);
	});

	test('done claims: a file marked done that the commit does not list is flagged; the others are not', () => {
		const ev = new ChangeEvidence();
		ev.add('anyagent_run_command', { command: 'git show --stat a47b8a3f90a' }, GIT_SHOW);
		const claims = findUnprovenDoneClaims(TABLE, ev);
		assert.deepStrictEqual(claims.map(c => c.file), ['componentPalette.ts']);
		// allow-any-unicode-next-line
		assert.strictEqual(claims[0].quote, '| componentPalette.ts | ✅ 完成 |');
		const msg = accuracyCheckMessage({ claims, estimates: [] }, ev);
		// the message quotes the claim and says what the evidence showed
		// allow-any-unicode-next-line
		assert.ok(msg.includes('"| componentPalette.ts | ✅ 完成 |" says componentPalette.ts is done, but no commit, diff or file change of this run shows componentPalette.ts.'), msg);
		assert.ok(msg.includes('`git show --stat a47b8a3f90a` (7 files: customModuleSchemaEditor.ts, templateYaml.ts, componentTools.ts, aiAgentConfig.ts, aiAgentCardRunner.ts, design.md, package.json)'), msg);
		// allow-any-unicode-next-line
		assert.match(msg, /未核实 \/ not verified/);
		assert.match(msg, /give your whole final answer again: it replaces the earlier one/);
	});

	test('done claims: no evidence at all flags each claimed file; edit / write results and listings are evidence', () => {
		const none = new ChangeEvidence();
		assert.deepStrictEqual(findUnprovenDoneClaims(TABLE, none).map(c => c.file), ['customModuleSchemaEditor.ts', 'componentPalette.ts', 'templateYaml.ts']);
		const ev = new ChangeEvidence();
		ev.add('anyagent_edit_file', { path: '/p/src/componentPalette.ts', old_text: 'a', new_text: 'b' }, '{"success":true,"path":"/p/src/componentPalette.ts"}');
		ev.add('anyagent_write_file', JSON.stringify({ path: '/p/src/customModuleSchemaEditor.ts', content: 'x' }), '{"success":true}');
		ev.add('anyagent_list_files', { path: '/p' }, 'src/\nsrc/templateYaml.ts (12 B)');
		assert.deepStrictEqual(findUnprovenDoneClaims(TABLE, ev), []);
		// a failed edit is no evidence; a plain file read is no evidence
		const weak = new ChangeEvidence();
		weak.add('anyagent_edit_file', { path: '/p/src/componentPalette.ts' }, 'Error: old_text not found', true);
		weak.add('anyagent_read_file', { path: '/p/src/componentPalette.ts' }, 'export const x = 1;\n// componentPalette.ts');
		weak.add('anyagent_get_ticket_data', {}, '{"value":"componentPalette.ts done"}');
		assert.deepStrictEqual(findUnprovenDoneClaims('- componentPalette.ts: done', weak).map(c => c.file), ['componentPalette.ts']);
		// a diff from any tool counts (e.g. a git diff the explore helper returned)
		const diff = new ChangeEvidence();
		diff.add('anyagent_explore', { task: 'x' }, 'diff --git a/src/componentPalette.ts b/src/componentPalette.ts\n+a');
		assert.deepStrictEqual(findUnprovenDoneClaims('- componentPalette.ts: done', diff), []);
	});

	test('done claims: only list items / table rows with a done marker and a file name with an extension', () => {
		const ev = new ChangeEvidence();
		const flagged = (text: string) => findUnprovenDoneClaims(text, ev).map(c => c.file);
		// allow-any-unicode-next-line
		assert.deepStrictEqual(flagged('componentPalette.ts 已完成。'), [], 'a plain sentence is not checked');
		assert.deepStrictEqual(flagged('- componentPalette is done'), [], 'no extension');
		assert.deepStrictEqual(flagged('- componentPalette.ts: next step'), [], 'no done marker');
		// allow-any-unicode-next-line
		assert.deepStrictEqual(flagged('- componentPalette.ts: 未完成'), [], 'not done');
		// allow-any-unicode-next-line
		assert.deepStrictEqual(flagged('| componentPalette.ts | ✅ 完成（未核实 / not verified） |'), [], 'marked not verified');
		assert.deepStrictEqual(flagged('- componentPalette.ts: not committed yet'), []);
		assert.deepStrictEqual(flagged('```\n- componentPalette.ts: done\n```'), [], 'code block');
		assert.deepStrictEqual(flagged('- see https://x.org/a/b.html: done'), [], 'URL');
		assert.deepStrictEqual(flagged('1. `src/a/componentPalette.ts` committed'), ['src/a/componentPalette.ts']);
		assert.deepStrictEqual(flagged('* Node.js setup completed'), [], 'Node.js is not a checked extension');
		// the same file twice is one claim
		assert.strictEqual(findUnprovenDoneClaims('- a.ts done\n- a.ts committed', ev).length, 1);
		// a path in the evidence matches its file name, and a shorter path ending
		ev.add('anyagent_run_command', { command: 'git log --stat -1' }, ' src/vs/x/componentPalette.ts | 3 ++-\n 1 file changed');
		assert.deepStrictEqual(flagged('- componentPalette.ts done\n- x/componentPalette.ts done\n- src/vs/x/componentPalette.ts done'), []);
		assert.deepStrictEqual(flagged('- y/componentPalette.ts done'), ['y/componentPalette.ts']);
	});

	test('estimate parser: zh and en, ranges and single values, the real case', () => {
		// allow-any-unicode-next-line
		const real = parseEstimate('预计 320–490 steps × 5–15 s per step = 2.5–5 小时');
		assert.deepStrictEqual(real, { steps: [320, 490], perStepSec: [5, 15], statedSec: [9000, 18000] });
		// allow-any-unicode-next-line
		assert.deepStrictEqual(parseEstimate('大约 320-490 步，每步 5-15 秒，总共 2.5-5 小时'), { steps: [320, 490], perStepSec: [5, 15], statedSec: [9000, 18000] });
		// allow-any-unicode-next-line
		assert.deepStrictEqual(parseEstimate('300 步 × 30 秒/步 ≈ 150 分钟'), { steps: [300, 300], perStepSec: [30, 30], statedSec: [9000, 9000] });
		assert.deepStrictEqual(parseEstimate('About 400 steps at 20 seconds per step, so about 2 hours 15 min.'), { steps: [400, 400], perStepSec: [20, 20], statedSec: [8100, 8100] });
		assert.deepStrictEqual(parseEstimate('200 to 300 steps x 1-2 min per step = 4 to 10 h'), { steps: [200, 300], perStepSec: [60, 120], statedSec: [14400, 36000] });
		assert.deepStrictEqual(parseEstimate('240 steps, 30s/step: 2h'), { steps: [240, 240], perStepSec: [30, 30], statedSec: [7200, 7200] });
		assert.deepStrictEqual(parseEstimate('~400 steps × 5–15 sec each step → 33–100 minutes'), { steps: [400, 400], perStepSec: [5, 15], statedSec: [1980, 6000] });
		// missing a part, or two step counts: not an estimate
		assert.strictEqual(parseEstimate('320–490 steps, about 2.5 h'), undefined);
		assert.strictEqual(parseEstimate('5-15 s per step, 2 h'), undefined);
		assert.strictEqual(parseEstimate('320 steps × 5 s per step'), undefined);
		// allow-any-unicode-next-line
		assert.strictEqual(parseEstimate('上次 239 步用了 2 小时，这次 300 步 × 30 秒/步 = 2.5 小时'), undefined);
		// "h" / "s" inside words are not units
		assert.strictEqual(parseEstimate('300 steps × 30 s per step, then 5 hosts'), undefined);
	});

	test('estimate judge: more than 2x off at either end is flagged with the computed range', () => {
		const real = judgeEstimate({ steps: [320, 490], perStepSec: [5, 15], statedSec: [9000, 18000] });
		assert.deepStrictEqual(real.computedSec, [1600, 7350]);
		assert.ok(real.off && real.factor > 5);
		assert.ok(!judgeEstimate({ steps: [320, 490], perStepSec: [5, 15], statedSec: [1800, 7200] }).off);
		assert.ok(!judgeEstimate({ steps: [300, 300], perStepSec: [30, 30], statedSec: [9000, 9000] }).off);
		// a single stated value inside the range, or within 2x of it
		assert.ok(!judgeEstimate({ steps: [100, 200], perStepSec: [10, 10], statedSec: [3000, 3000] }).off);
		assert.ok(judgeEstimate({ steps: [100, 200], perStepSec: [10, 10], statedSec: [5000, 5000] }).off);
		assert.ok(judgeEstimate({ steps: [100, 100], perStepSec: [60, 60], statedSec: [600, 600] }).off, '10x too small');
		assert.strictEqual(formatSeconds(1600), '27 min');
		assert.strictEqual(formatSeconds(7350), '2.0 h');
		assert.strictEqual(formatSeconds(40), '40 s');
	});

	test('estimates in an answer: a line, a paragraph; the message shows the computed range', () => {
		// allow-any-unicode-next-line
		const answer = '结论：重新跑一遍要很久。\n\n1. 预计 320–490 steps × 5–15 s per step = 2.5–5 小时\n2. 上次真实运行 239 步用了 2 小时，没有跑完';
		const found = findEstimateMismatches(answer);
		assert.strictEqual(found.length, 1);
		// allow-any-unicode-next-line
		assert.strictEqual(found[0].quote, '1. 预计 320–490 steps × 5–15 s per step = 2.5–5 小时');
		const msg = accuracyCheckMessage({ claims: [], estimates: found }, new ChangeEvidence());
		assert.ok(msg.includes('320-490 steps x 5-15 s per step = 1600-7350 s, about 27 min-2.0 h; the answer says 2.5 h-5.0 h'), msg);
		assert.match(msg, /show the arithmetic/);
		// spread over the lines of one paragraph
		const para = findEstimateMismatches('Steps: about 300 steps\nTime: 10 s per step\nTotal: 5 h\n\nNext: run it.');
		assert.strictEqual(para.length, 1);
		assert.deepStrictEqual(para[0].computedSec, [3000, 3000]);
		// consistent ones
		// allow-any-unicode-next-line
		assert.deepStrictEqual(findEstimateMismatches('预计 320–490 步 × 5–15 秒/步 ≈ 0.5–2 小时'), []);
		assert.deepStrictEqual(findEstimateMismatches('Steps: about 300 steps\nTime: 10 s per step\nTotal: 50 min'), []);
		assert.strictEqual(checkAnswerAccuracy('Nothing to check here: 3 files, 2 h.', new ChangeEvidence()), undefined);
	});

	test('Agent Central check: one round with a row and a line, then a "not verified" line', () => {
		const rows: string[] = [];
		const shown: string[] = [];
		const check = createCentralAccuracyCheck({ evidence: new ChangeEvidence(), onRow: (l, full) => rows.push(`${l}\n${full}`), onToken: t => shown.push(t), languageRule: 'Answer in Chinese (the user\'s language).' });
		const first = check('- componentPalette.ts: done', undefined);
		assert.ok(first?.retry && first.backToTools);
		assert.ok(first!.retry!.endsWith('Answer in Chinese (the user\'s language).'));
		assert.match(rows[0], /^Answer check 1: 1 done claim without evidence, sent back\nAnswer check 1 \(no model\): 1 done claim without evidence \(sent back\)/);
		assert.match(shown[0], /\*\(AnyAgent check: 1 done claim without evidence\. The AI checks and corrects it\.\)\*/);
		assert.strictEqual(check('- componentPalette.ts: done', undefined), undefined);
		assert.match(shown[1], /not verified: `componentPalette\.ts` marked done without evidence\)\*/);
		assert.strictEqual(check('All good.', undefined), undefined);
		assert.strictEqual(rows.length, 2);
		// no steps left: no round
		const rows2: string[] = [];
		const c2 = createCentralAccuracyCheck({ evidence: new ChangeEvidence(), onRow: l => rows2.push(l), onToken: () => { } });
		assert.strictEqual(c2('- a.ts done', { stepsLeft: 0 }), undefined);
		assert.strictEqual(rows2[0], 'Answer check 1: 1 done claim without evidence');
	});

	test('the summary of earlier messages reaches the plan call and the completion check, labelled', () => {
		const messages = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `message ${i}` }));
		const history = buildHistoryWithSummary(messages, { text: 'The user asked to rename DEMOW-0116 and to fix the palette.', coveredCount: 4, updatedAt: 1 });
		assert.ok(history[0].text.startsWith(AGENT_CENTRAL_SUMMARY_TURN_INTRO));
		assert.strictEqual(history[1].text, AGENT_CENTRAL_SUMMARY_TURN_ACK);
		assert.match(AGENT_CENTRAL_SUMMARY_TURN_INTRO, /When that message asks about earlier messages, cover them from this summary\./);
		const ctx = intentContextOf(history)!;
		assert.ok(ctx.startsWith('Summary of the earlier messages of this chat: The user asked to rename DEMOW-0116'), ctx);
		assert.ok(ctx.includes('User: message 8') && ctx.includes('AI: message 11') && !ctx.includes('message 4'));
		assert.ok(!ctx.includes('Understood. I will use this summary'));
		const check = centralCheckContext(history);
		assert.ok(check.includes('Summary of the earlier messages of this chat: The user asked to rename DEMOW-0116'), check);
		assert.ok(check.includes('AI: message 11'));
		// no summary: as before
		assert.strictEqual(intentContextOf([{ role: 'user', text: 'hi' }]), 'User: hi');
	});
});
