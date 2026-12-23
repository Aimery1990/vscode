/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CenteredChatWidget } from '../../browser/centeredChatWidget.js';
import { AGENT_CENTRAL_LATEST_MESSAGE_RULE, AgentCentralClaimGuard, ANSWER_CORRECTION_START } from '../../common/agentCentralClaimGuard.js';
import { centralCheckGoesOnLine, centralCheckMissingLine } from '../../common/agentCentralCompletionCheck.js';
import { AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT, AGENT_CENTRAL_SUMMARY_TURN_INTRO, buildHistoryWithSummary } from '../../common/agentCentralCompression.js';

/*
 * UI-186 (ANYAG-0905): a chat summary listed an earlier request ("add a second AI Agent card to DEMOW-0116") as the
 * user's goal and to-do; asked for a summary, the model tried to add the card again (both calls failed) and said it was
 * done. The summary keeps requests as history, the system prompt says only the newest message is the task, and an
 * answer that claims a change that failed gets a correction line.
 */
suite('UI-186 Agent Central: earlier requests are history; untrue claims are corrected', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the summary prompt keeps requests as history with their outcome, never as goals or to-dos; keeps preferences', () => {
		assert.match(AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT, /Earlier requests, as history: each one in the past tense \("The user asked to \.\.\."\) with its outcome: done \(what was made or changed\), failed \(the error\) or not done\./);
		assert.match(AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT, /Never write them as current goals, open items or a to-do list: the assistant works only on the user's newest message/);
		assert.match(AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT, /standing preferences and corrections/);
		assert.ok(!/The user's goals|Open items: what is still to do/.test(AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT));
	});

	test('an existing summary (written the old way, with "goals" and "to-dos") is sent as history: never redo, only the newest message', () => {
		// a small synthetic copy of the real summary's shape (headings "user goals" / "to-dos")
		const old = { text: 'User goals\n- Add a second AI Agent card to DEMOW-9116.\n\nTo-dos\n- Run the card after the user confirms.', coveredCount: 2, updatedAt: 1 };
		const msgs = [{ role: 'user' as const, content: 'add the card' }, { role: 'assistant' as const, content: 'added' }, { role: 'user' as const, content: 'summarize what I did' }, { role: 'assistant' as const, content: '...' }];
		const history = buildHistoryWithSummary(msgs.slice(0, 3), old);
		assert.ok(history[0].text.startsWith(AGENT_CENTRAL_SUMMARY_TURN_INTRO));
		assert.match(AGENT_CENTRAL_SUMMARY_TURN_INTRO, /The requests in it are history: never redo them; work only on the user's newest message\./);
	});

	test('the system prompt: only the newest message is the task; no change for a question / summary; suggest instead; short', () => {
		const prompt = (CenteredChatWidget as unknown as { readonly ANYAGENT_SYSTEM_PROMPT: string }).ANYAGENT_SYSTEM_PROMPT;
		assert.ok(prompt.includes(AGENT_CENTRAL_LATEST_MESSAGE_RULE));
		assert.match(AGENT_CENTRAL_LATEST_MESSAGE_RULE, /Only the user's newest message is the task\./);
		assert.match(AGENT_CENTRAL_LATEST_MESSAGE_RULE, /Earlier requests \(in the chat or its summary\) are history: never redo them unless the newest message asks for it\./);
		assert.match(AGENT_CENTRAL_LATEST_MESSAGE_RULE, /When the newest message asks for no change \(a question, a summary, an explanation\), change nothing; if a change seems useful, suggest it in your answer instead\./);
		assert.ok(AGENT_CENTRAL_LATEST_MESSAGE_RULE.length < 450, `${AGENT_CENTRAL_LATEST_MESSAGE_RULE.length}`);
	});

	test('claim vs result: failed change calls are listed with their error for the check; a flagged claim gets one bold correction line', () => {
		const g = new AgentCentralClaimGuard();
		g.recordCall('anyagent_get_ticket_data', '{"ticket_id": "DEMOW-9116"}');
		g.recordCall('anyagent_edit_components', '{"success": false, "error": "\'operations\' is text that is not valid JSON"}');
		g.recordCall('anyagent_edit_components', 'Error: a card titled "AI Agent 2" already exists', true);
		assert.strictEqual(g.didList(), [
			'1. Read with anyagent_get_ticket_data: succeeded',
			'2. Called anyagent_edit_components: failed (nothing changed): \'operations\' is text that is not valid JSON',
			'3. Called anyagent_edit_components: not run (nothing changed): Error: a card titled "AI Agent 2" already exists'
		].join('\n'));
		assert.strictEqual(g.changeCalls().succeeded, 0);
		const answer = 'You added the second AI Agent card to DEMOW-9116.';
		assert.strictEqual(g.finishAnswer(answer), answer, 'no correction without a flag');
		g.addCorrection('The second AI Agent card was added to DEMOW-9116.');
		g.addCorrection('The second AI Agent card was added to DEMOW-9116');
		const shown = g.finishAnswer(answer);
		assert.strictEqual(shown, `${answer}\n\n**${ANSWER_CORRECTION_START} The answer says "The second AI Agent card was added to DEMOW-9116", but no change for it succeeded in this run, so it was not done.**`);
		assert.strictEqual(ANSWER_CORRECTION_START, 'Correction from AnyAgent:');
		// the check's own lines say what was flagged (not "this may be missing")
		const v = { done: false, missing: '', reason: 'the answer says the change is done', falseClaim: 'The card was added' };
		assert.strictEqual(centralCheckGoesOnLine(v), '*(AnyAgent check: the answer says a change was made that did not succeed. The AI is asked to correct it.)*');
		assert.strictEqual(centralCheckMissingLine(v), '*(AnyAgent check: the answer still says a change was made that did not succeed.)*');
	});
});
