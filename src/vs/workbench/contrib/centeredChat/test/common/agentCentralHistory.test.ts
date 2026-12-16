/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_DEFAULTS } from '../../../aiAgent/common/aiAgentConfig.js';
import { AGENT_CENTRAL_NO_ANSWER_TURN, AGENT_CENTRAL_STOPPED_NOTE, AGENT_CENTRAL_TOOLS_ONLY_TURN, agentCentralStepLimitMessage, buildAgentCentralHistory, fitChatAnswerForDisplay, NO_TOOL_CLAIM_NOTE, splitToolBlocks, summarizeToolBlocks, toolUseNote, withStoppedNote } from '../../common/agentCentralHistory.js';
import { FAKE_CLAIM_NUDGE_SHOWN, FAKE_CLAIM_WARNING } from '../../common/agentCentralClaimGuard.js';
import { conversationTurns } from '../../../aiAgent/common/agentLoop.js';
import { AGENT_CENTRAL_MAX_STEPS } from '../../common/agentCentralTools.js';

/*
 * CI-146 (ANYAG-0632): Agent Central sends the earlier turns of the chat (tool blocks summarized, newest turns within
 * a cap), raises its step limit to the AI Agent default and says so when it stops there.
 */
suite('CI-146 Agent Central conversation history', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// an answer as the chat stores it: text, then the tool blocks _runChatToolCall writes, then text
	const answer = [
		'Let me read the canvas first.',
		'',
		'> **AI Invoking Tool:** `anyagent_get_workflow`',
		'>',
		'> **Parameters:**',
		'> ```json',
		'> {"ticket_id": "CIRM-0001"}',
		'> ```',
		'>',
		'> **Result:**',
		'> ```json',
		'> {"nodes": [1, 2, 3]}',
		'> ```',
		'> **Tool Completed Successfully**',
		'',
		'',
		'> **AI Invoking Tool:** `anyagent_edit_workflow`',
		'>',
		'> **Result:**',
		'> ```json',
		'> {"error": "bad"}',
		'> ```',
		'> **Tool Failed:** bad',
		'',
		'The skeleton is drawn.',
		'',
		'> a quote the model wrote itself stays'
	].join('\n');

	test('CI-172: tool blocks are taken out of the answer text and listed separately (failed ones marked)', () => {
		const split = splitToolBlocks(answer);
		assert.strictEqual(split.text, 'Let me read the canvas first.\n\nThe skeleton is drawn.\n\n> a quote the model wrote itself stays');
		assert.deepStrictEqual(split.tools, [{ name: 'anyagent_get_workflow', count: 1, failed: false }, { name: 'anyagent_edit_workflow', count: 1, failed: true }]);
		// the summary request / chat search get a third-person record, never "I used these tools"
		const s = summarizeToolBlocks(answer);
		assert.strictEqual(s, 'Let me read the canvas first.\n\n(AnyAgent record: tools called here: anyagent_get_workflow (1 time), anyagent_edit_workflow (1 time, failed))\n\nThe skeleton is drawn.\n\n> a quote the model wrote itself stays');
		assert.ok(!s.includes('"nodes"') && !s.includes('I used'));
	});

	test('the same tool many times in a row is named once with a count', () => {
		const block = (name: string) => `> **AI Invoking Tool:** \`${name}\`\n>\n> **Result:**\n> \`\`\`json\n> {}\n> \`\`\`\n> **Tool Completed Successfully**\n`;
		const text = `Watching.\n\n${[1, 2, 3].map(() => block('anyagent_get_workflow_state')).join('\n')}\n${block('anyagent_stop_workflow')}\nStopped.`;
		assert.deepStrictEqual(splitToolBlocks(text).tools.map(t => [t.name, t.count]), [['anyagent_get_workflow_state', 3], ['anyagent_stop_workflow', 1]]);
		assert.strictEqual(toolUseNote(splitToolBlocks(text).tools), '(AnyAgent note, written by the app: in the answer above, the assistant really called these tools: anyagent_get_workflow_state (3 times), anyagent_stop_workflow (1 time). Their results are not repeated here; read the current state with tools when you need it. Only real tool calls change anything.)');
	});

	test('history: user and assistant turns, oldest first, tool results left out', () => {
		const h = buildAgentCentralHistory([
			{ role: 'user', content: 'Just draw the flow first.' },
			{ role: 'assistant', content: answer }
		]);
		// CI-172: the answer turn has only the assistant's words; the app's note on the tools is a user turn after it
		assert.deepStrictEqual(h.map(m => m.role), ['user', 'assistant', 'user']);
		assert.strictEqual(h[0].text, 'Just draw the flow first.');
		assert.strictEqual(h[1].text, 'Let me read the canvas first.\n\nThe skeleton is drawn.\n\n> a quote the model wrote itself stays');
		assert.ok(!h[1].text.includes('{"nodes"'));
		assert.strictEqual(h[2].text, toolUseNote(splitToolBlocks(answer).tools));
	});

	test('CI-172: no tool record in the assistant voice; the note starts the next user turn; the current message joins it', () => {
		const h = buildAgentCentralHistory([
			{ role: 'user', content: 'Build it.' },
			{ role: 'assistant', content: answer },
			{ role: 'user', content: 'Now add a review stage.' },
			{ role: 'assistant', content: 'Added.\n\n> **AI Invoking Tool:** `anyagent_edit_workflow`\n>\n> **Result:**\n> {}\n> **Tool Completed Successfully**\n' }
		]);
		for (const m of h.filter(t => t.role === 'assistant')) {
			assert.ok(!/I used these tools|AI Invoking Tool|AnyAgent note|Tool Completed/.test(m.text), m.text);
		}
		assert.deepStrictEqual(h.map(m => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
		assert.ok(h[2].text.startsWith('(AnyAgent note, written by the app: in the answer above, the assistant really called these tools: anyagent_get_workflow (1 time), anyagent_edit_workflow (1 time, failed).'));
		assert.ok(h[2].text.endsWith('\n\nNow add a review stage.'));
		const turns = conversationTurns(h, 'Design a V-model workflow.');
		assert.deepStrictEqual(turns.map(t => t.role), ['user', 'assistant', 'user', 'assistant', 'user']);
		assert.match(turns[4].text, /^\(AnyAgent note[^\n]*anyagent_edit_workflow \(1 time\)[^\n]*\)\n\nDesign a V-model workflow\.$/);
		// an answer made of tool calls only keeps its turn
		const only = buildAgentCentralHistory([{ role: 'user', content: 'Go.' }, { role: 'assistant', content: '> **AI Invoking Tool:** `anyagent_get_workflow`\n> **Tool Completed Successfully**' }]);
		assert.deepStrictEqual(only.map(m => m.text.slice(0, 20)), ['Go.', AGENT_CENTRAL_TOOLS_ONLY_TURN.slice(0, 20), '(AnyAgent note, writ']);
	});

	test('CI-172: the guard lines of an earlier answer are left out of it; the note says it called no tool', () => {
		const guarded = `I cleared the old nodes and created 8 stages.\n\n${FAKE_CLAIM_NUDGE_SHOWN}\n\nDone, all linked.\n\n**${FAKE_CLAIM_WARNING}**`;
		const h = buildAgentCentralHistory([{ role: 'user', content: 'Build it.' }, { role: 'assistant', content: guarded }, { role: 'user', content: 'Why?' }]);
		assert.strictEqual(h[1].text, 'I cleared the old nodes and created 8 stages.\n\nDone, all linked.');
		assert.strictEqual(h[2].text, `${NO_TOOL_CLAIM_NOTE}\n\nWhy?`);
	});

	test('cap: the newest turns are kept; it starts with a user turn; a long turn is cut in the middle', () => {
		const msgs = Array.from({ length: 30 }, (_, i) => ({ role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant', content: `turn ${i}` }));
		const h = buildAgentCentralHistory(msgs, { maxTurns: 5 });
		assert.strictEqual(h[0].role, 'user');
		assert.deepStrictEqual(h.map(m => m.text), ['turn 26', 'turn 27', 'turn 28', 'turn 29']);
		const long = buildAgentCentralHistory([{ role: 'user', content: 'A'.repeat(500) + 'B'.repeat(500) }], { turnChars: 200 });
		assert.ok(long[0].text.length < 300 && long[0].text.startsWith('AAA') && long[0].text.endsWith('BBB') && /left out/.test(long[0].text));
		const budget = buildAgentCentralHistory([{ role: 'user', content: 'x'.repeat(100) }, { role: 'assistant', content: 'y'.repeat(100) }, { role: 'user', content: 'z'.repeat(100) }], { maxChars: 250 });
		// UI-123: the unanswered last user message gets the no-answer assistant turn
		assert.deepStrictEqual(budget.map(m => m.text[0]), ['z', '(']);
	});

	test('a very long answer is shown with its beginning and its end (the last lines stay visible), whole tool blocks left out', () => {
		const block = (k: number) => `\n\n> **AI Invoking Tool:** \`tool_${k}\`\n> ${'x'.repeat(900)}\n> **Tool Completed Successfully**`;
		const text = `Start.${Array.from({ length: 200 }, (_, k) => block(k)).join('')}\n\n**I stopped after 20 steps**`;
		const shown = fitChatAnswerForDisplay(text, 20000);
		assert.ok(shown.length <= 20000 + 200, String(shown.length));
		assert.ok(shown.startsWith('Start.'));
		assert.ok(shown.endsWith('**I stopped after 20 steps**'));
		assert.match(shown, /Some tool calls in the middle of this answer are not shown/);
		assert.match(shown.split('not shown: the answer is too long to show in full.)*')[1], /^\n\n> \*\*AI Invoking Tool:\*\* `tool_\d+`/, 'the end starts at a whole tool block');
		assert.strictEqual(fitChatAnswerForDisplay('short'), 'short');
	});

	test('step limit: 40 (CI-170), the AI Agent default; the message says how many steps and to say continue', () => {
		assert.strictEqual(AGENT_CENTRAL_MAX_STEPS, 40);
		assert.strictEqual(AGENT_CENTRAL_MAX_STEPS, AI_AGENT_DEFAULTS.agentMaxSteps);
		const m = agentCentralStepLimitMessage(20);
		assert.match(m, /I stopped after 20 steps/);
		assert.match(m, /Say "continue"/);
	});
});

/*
 * UI-123 (ANYAG-0650): an answer stopped by the user ends with the stop note (also when nothing was received yet), and
 * a stopped message stays its own turn: the next message is never merged with it.
 */
suite('UI-123 Agent Central stopped answers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the stop note: alone when nothing was received; after the text received so far; never twice', () => {
		assert.strictEqual(withStoppedNote(''), AGENT_CENTRAL_STOPPED_NOTE);
		assert.strictEqual(withStoppedNote('  \n'), AGENT_CENTRAL_STOPPED_NOTE);
		assert.strictEqual(withStoppedNote('Half an answ'), `Half an answ\n\n${AGENT_CENTRAL_STOPPED_NOTE}`);
		const tool = 'Reading.\n\n> **AI Invoking Tool:** `anyagent_get_ticket`\n>\n> **Parameters:**\n> ```json\n> {}\n> ```\n';
		assert.strictEqual(withStoppedNote(tool), `${tool.trimEnd()}\n\n${AGENT_CENTRAL_STOPPED_NOTE}`);
		assert.strictEqual(withStoppedNote(withStoppedNote('x')), withStoppedNote('x'));
		assert.strictEqual(AGENT_CENTRAL_STOPPED_NOTE, '*(Generation stopped by user)*');
	});

	test('a stopped answer is its own assistant turn; the next message is sent on its own', () => {
		const history = buildAgentCentralHistory([
			{ role: 'user', content: 'First question.' },
			{ role: 'assistant', content: withStoppedNote('') }
		]);
		const turns = conversationTurns(history, 'Second question.');
		assert.deepStrictEqual(turns.map(t => t.role), ['user', 'assistant', 'user']);
		assert.deepStrictEqual(turns.map(t => t.text), ['First question.', AGENT_CENTRAL_STOPPED_NOTE, 'Second question.']);
	});

	test('a stopped answer during a tool call: the tool line and the stop note', () => {
		const stopped = withStoppedNote('Let me look.\n\n> **AI Invoking Tool:** `anyagent_get_ticket`\n>\n> **Parameters:**\n> ```json\n> {}\n> ```');
		const h = buildAgentCentralHistory([{ role: 'user', content: 'Q' }, { role: 'assistant', content: stopped }]);
		assert.strictEqual(h[1].text, `Let me look.\n\n${AGENT_CENTRAL_STOPPED_NOTE}`);
		assert.match(h[2].text, /^\(AnyAgent note[^)]*anyagent_get_ticket \(1 time\)/);
	});

	test('a user message without an answer (empty answer saved before UI-123, or none) still alternates', () => {
		const emptyAnswer = buildAgentCentralHistory([
			{ role: 'user', content: 'One.' },
			{ role: 'assistant', content: '' },
			{ role: 'user', content: 'Two.' },
			{ role: 'assistant', content: 'Answer two.' }
		]);
		assert.deepStrictEqual(emptyAnswer.map(m => [m.role, m.text]), [['user', 'One.'], ['assistant', AGENT_CENTRAL_NO_ANSWER_TURN], ['user', 'Two.'], ['assistant', 'Answer two.']]);
		const lastUnanswered = buildAgentCentralHistory([{ role: 'user', content: 'One.' }]);
		const turns = conversationTurns(lastUnanswered, 'Two.');
		assert.deepStrictEqual(turns.map(t => [t.role, t.text]), [['user', 'One.'], ['assistant', AGENT_CENTRAL_NO_ANSWER_TURN], ['user', 'Two.']]);
		assert.deepStrictEqual(buildAgentCentralHistory([]), []);
	});
});
