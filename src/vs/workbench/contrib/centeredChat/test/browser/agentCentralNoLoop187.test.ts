/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NO_PROGRESS_TOOLS_OFF_NOTICE } from '../../../aiAgent/common/agentLongRun.js';
import { AGENT_CODING_COMPACTION } from '../../../aiAgent/common/codingTools.js';
import { CenteredChatWidget } from '../../browser/centeredChatWidget.js';
import { AGENT_CENTRAL_ANSWER_RULE, buildConclusionRequest, needsConclusionCall, wrapUpRowLabel } from '../../common/agentCentralConclusion.js';
import { AgentCentralClaimGuard, ANSWER_CORRECTION_START } from '../../common/agentCentralClaimGuard.js';
import { CENTRAL_CHECK_LINE_START, centralRewriteLine, withoutCheckLines } from '../../common/agentCentralCompletionCheck.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { NO_PROGRESS_NOTE } from '../../../aiAgent/common/repeatFileReads.js';
import { AgentCentralRepeatedReads, NO_PROGRESS_REMINDER, READ_LOOP_REMINDER } from '../../common/agentCentralRepeatReads.js';

/*
 * UI-187 (ANYAG-0915): Agent Central's side of the fix (see aiAgent/test/browser/noLoopLanguage187.test.ts for the shared
 * parts): repeated file reads are blocked steps, calls that bring nothing new remind and then end the reading, every
 * text AnyAgent adds names the answer language, a rewritten answer replaces the one in the wrong language, and the
 * system prompt asks to answer the actual questions one by one.
 */
suite('UI-187 Agent Central: no read loops, answer language, useful answers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LANG = 'Answer in Chinese (the user\'s language).';
	const FILE = '/proj/src/entityDetailEditor.ts';
	const result = (from: number, to: number) => JSON.stringify({ success: true, path: FILE, lines: `${from}-${to} of 27461`, content: 'x'.repeat(3000) });

	test('a file range read again is blocked (a blocked step), with the language; other read tools keep the CI-167 rule', () => {
		// no shortening (Agent Central without files and commands): never read again
		const r = new AgentCentralRepeatedReads(undefined, LANG);
		const args = { path: FILE, start_line: 1290, end_line: 1320 };
		assert.strictEqual(r.checkCall('anyagent_read_file', args, 1), undefined);
		r.ran('anyagent_read_file', args, result(1290, 1320), 1, false);
		for (let i = 0; i < 5; i++) {
			const c = r.checkCall('anyagent_read_file', { path: FILE, start_line: 1295, end_line: 1300 }, 2 + i);
			assert.ok(c?.kind === 'block', `blocked every time (${i})`);
			assert.ok(c.text.endsWith(LANG));
			assert.strictEqual(r.check('anyagent_read_file', args, 9), c.text, 'check() gives the same block text');
		}
		// a ticket read: the CI-167 rule (the second is blocked, a third runs), with the language
		assert.strictEqual(r.check('anyagent_get_ticket_data', { ticket_id: 'DEMOW-0116' }, 3), undefined);
		r.ran('anyagent_get_ticket_data', { ticket_id: 'DEMOW-0116' }, '{}', 3, false);
		assert.ok(r.check('anyagent_get_ticket_data', { ticket_id: 'DEMOW-0116' }, 4)!.endsWith(LANG));
		assert.strictEqual(r.check('anyagent_get_ticket_data', { ticket_id: 'DEMOW-0116' }, 5), undefined);
		// the UI-185 reminder names the language too
		const loop = new AgentCentralRepeatedReads(undefined, LANG);
		for (const f of ['a', 'a/b']) {
			loop.readLoopReminder('anyagent_list_files', { folder: f });
		}
		assert.strictEqual(loop.readLoopReminder('anyagent_list_files', { folder: 'a/b/c' }), `${READ_LOOP_REMINDER} ${LANG}`);
	});

	test('Agent Central with files: a read shortened by CI-188 (8 newest results kept, 1500 characters) may run once more', () => {
		const r = new AgentCentralRepeatedReads(AGENT_CODING_COMPACTION, LANG);
		const args = { path: FILE, start_line: 1, end_line: 40 };
		r.ran('anyagent_read_file', args, result(1, 40), 1, false);
		for (let i = 0; i < AGENT_CODING_COMPACTION.keepRecent; i++) {
			r.ran('anyagent_search_files', { query: `q${i}` }, '{"success": true}', 2 + i, false);
		}
		const c = r.checkCall('anyagent_read_file', args, 20);
		assert.ok(c?.kind === 'reread' && c.text.endsWith(LANG), JSON.stringify(c));
	});

	test('calls with nothing new: a note (with the language) at 3, a stall at 6; after the change of approach the reminder to answer; the steps say why', () => {
		const r = new AgentCentralRepeatedReads(undefined, LANG);
		const actions = Array.from({ length: 6 }, () => r.afterCall('anyagent_read_file', 'Not run again', true));
		assert.deepStrictEqual(actions, [undefined, undefined, 'remind', undefined, undefined, 'stalled']);
		assert.deepStrictEqual(r.repeated, ['anyagent_read_file (6 times)']);
		assert.strictEqual(r.noProgressReminder, `${NO_PROGRESS_NOTE} ${LANG}`);
		r.approachChanged();
		assert.strictEqual(r.repeated, undefined, 'the count starts again');
		assert.strictEqual(r.noProgressReminder, `${NO_PROGRESS_REMINDER} ${LANG}`);
		assert.strictEqual(wrapUpRowLabel(NO_PROGRESS_TOOLS_OFF_NOTICE), 'Nothing new in the last calls: tools turned off, the AI writes its answer');
		// tools off and no words after: the conclusion call writes the answer
		assert.strictEqual(needsConclusionCall('done', '> **AI Invoking Tool:** `anyagent_read_file`\n> x', true), true);
		assert.strictEqual(needsConclusionCall('done', '> **AI Invoking Tool:** `anyagent_read_file`\n> x', false), false);
		assert.strictEqual(needsConclusionCall('done', '> **AI Invoking Tool:** `anyagent_read_file`\n> x\n\nThe answer.', true), false);
		assert.match(buildConclusionRequest('Q', { recent: 'R' }, LANG), /Write the answer now\. Answer in Chinese \(the user's language\)\.$/);
	});

	test('the rewritten answer replaces the one in the wrong language, with one check line (left out of the history)', () => {
		const g = new AgentCentralClaimGuard();
		g.recordCall('anyagent_read_file', '{"success": true}');
		const steps = '> **AI Invoking Tool:** `anyagent_read_file`\n> ok';
		const english = '### Analysis of the Intent and Strategy\n1. The cards build a reader.';
		// allow-any-unicode-next-line
		const chinese = '结论：两张卡片在做一个读取组件。';
		g.setRewrite(english, chinese, centralRewriteLine('Chinese'));
		const shown = g.finishAnswer(`${steps}\n\n${english}`);
		assert.strictEqual(shown, `${steps}\n\n${chinese}\n\n${CENTRAL_CHECK_LINE_START} the answer was not in Chinese, the user's language, so it was rewritten in Chinese.)*`);
		assert.strictEqual(withoutCheckLines(shown).trim(), `${steps}\n\n${chinese}`);
		const p = new AgentCentralProgress(40);
		p.addRewriteRow('qwen3-coder', 'Chinese', undefined, 1200);
		p.addRewriteRow('qwen3-coder', 'Chinese', 'HTTP 500', 10);
		assert.deepStrictEqual(p.rows.slice(-2).map(r => [r.label, r.state]), [['Answer rewritten in Chinese, the user\'s language (qwen3-coder)', 'ok'], ['Answer rewritten in Chinese, the user\'s language (qwen3-coder): failed', 'failed']]);
	});

	test('failed change calls are counted (a false claim may be about them); blocked reads are not', () => {
		const g = new AgentCentralClaimGuard();
		g.recordCall('anyagent_read_file', 'Not run again', true);
		assert.strictEqual(g.changeCalls().failed, 0);
		g.recordCall('anyagent_edit_components', '{"success": false, "error": "exists"}');
		assert.strictEqual(g.changeCalls().failed, 1);
		g.addCorrection('I added the card.');
		assert.ok(g.finishAnswer('I added the card.').includes(`**${ANSWER_CORRECTION_START} The answer says "I added the card", but no change for it succeeded`));
	});

	test('the system prompt: answer the actual questions one by one with specifics, never a template; still short', () => {
		assert.match(AGENT_CENTRAL_ANSWER_RULE, /4\. Answer each question asked, one by one, with specifics you read \(names, run results, numbers\), never a template\./);
		const prompt = (CenteredChatWidget as unknown as { readonly ANYAGENT_SYSTEM_PROMPT: string }).ANYAGENT_SYSTEM_PROMPT;
		assert.ok(prompt.includes(AGENT_CENTRAL_ANSWER_RULE));
		// CI-215: + the evidence, estimate and earlier-messages rules
		assert.ok(AGENT_CENTRAL_ANSWER_RULE.length < 1400, `${AGENT_CENTRAL_ANSWER_RULE.length}`);
	});
});
