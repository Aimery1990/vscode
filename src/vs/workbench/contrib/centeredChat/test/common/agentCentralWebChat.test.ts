/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_CENTRAL_WEB_PROMPT, AGENT_CENTRAL_WEB_TOOL_IDS, isAgentCentralWebTool, IWebChatMessage, WEB_CHAT_LIST_MAX, WEB_CHAT_TEXT_MAX, webChatList, webChatMessagesAfter, webChatText, webChatWindow, webHideHomeFolder, webImagePlaceholders, webMessageId, webShortenToolBlocks, webToolRefusal } from '../../common/agentCentralWebChat.js';
import { AGENT_CENTRAL_TOOL_IDS } from '../../common/agentCentralTools.js';

suite('Agent Central conversations from AnyAgent Web (ANYAG-0573)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('only the read tools (CI-162: with the chat history search) and the three memory tools (CI-161), all of them Agent Central tools', () => {
		assert.deepStrictEqual([...AGENT_CENTRAL_WEB_TOOL_IDS].sort(), ['anyagent_get_ticket_data', 'anyagent_get_ticket_history', 'anyagent_list_workspaces', 'anyagent_memory_list', 'anyagent_memory_read', 'anyagent_memory_write', 'anyagent_query_workspace_tree', 'anyagent_read_run_log', 'anyagent_search_chat_history']);
		assert.ok(isAgentCentralWebTool('anyagent_read_run_log'), 'CI-178: the phone Chat can read run logs');
		assert.ok(AGENT_CENTRAL_WEB_PROMPT.includes('anyagent_read_run_log'));
		for (const id of AGENT_CENTRAL_WEB_TOOL_IDS) {
			assert.ok(AGENT_CENTRAL_TOOL_IDS.includes(id), id);
		}
		for (const id of ['anyagent_update_ticket', 'anyagent_delete_ticket', 'anyagent_run_ticket', 'anyagent_create_ticket', 'anyagent_execute_workflow', 'CREATE_TICKETS']) {
			assert.strictEqual(isAgentCentralWebTool(id), false, id);
		}
		assert.ok(webToolRefusal('anyagent_update_ticket').startsWith('Not run: anyagent_update_ticket'));
		assert.ok(AGENT_CENTRAL_WEB_PROMPT.includes('only READ'));
		assert.ok(AGENT_CENTRAL_WEB_PROMPT.includes('The one exception is long-term memory: anyagent_memory_list, anyagent_memory_read, anyagent_memory_write'));
	});

	test('poll returns the messages after the last finished one; a reply being written comes again', () => {
		const m: IWebChatMessage[] = [
			{ id: 'u1', role: 'user', text: 'hi', done: true },
			{ id: 'a1', role: 'assistant', text: 'hello', done: true },
			{ id: 'u2', role: 'user', text: 'more', done: true },
			{ id: 'a2', role: 'assistant', text: 'wri', done: false },
		];
		assert.deepStrictEqual(webChatMessagesAfter(m, undefined).map(x => x.id), ['u1', 'a1', 'u2', 'a2']);
		assert.deepStrictEqual(webChatMessagesAfter(m, 'a1').map(x => x.id), ['u2', 'a2']);
		assert.deepStrictEqual(webChatMessagesAfter(m, 'a2').map(x => x.id), ['a2']);
		assert.deepStrictEqual(webChatMessagesAfter(m, 'unknown').map(x => x.id), ['u1', 'a1', 'u2', 'a2']);
	});

	suite('UI-156: the computer\'s chats on the website', () => {
		const toolBlock = (name: string, end = '> **Tool Completed Successfully**') => `> **AI Invoking Tool:** \`${name}\`\n>\n> **Parameters:**\n> \`\`\`json\n> {"ticket_id": "A-1"}\n> \`\`\`\n>\n> **Result:**\n> \`\`\`json\n> {"title": "x"}\n> \`\`\`\n${end}`;

		test('the list: chats with messages only, the one used last first, the user\'s name for a chat, counts and where it started', () => {
			const r = webChatList([
				{ id: 'old', title: 'Old chat', createdAt: 1, updatedAt: 100, messages: [1, 2] },
				{ id: 'empty', title: 'New Conversation', createdAt: 1, updatedAt: 999, messages: [] },
				{ id: 'new', title: 'Web: hello', createdAt: 1, updatedAt: 300, source: 'web', messages: [1] },
				{ id: 'named', title: 'auto', customTitle: 'My plan', createdAt: 1, updatedAt: 200, messages: [1, 2, 3] },
			], '/Users/someone');
			assert.strictEqual(r.total, 3);
			assert.deepStrictEqual(r.chats, [
				{ id: 'new', title: 'Web: hello', updated_at: 300, message_count: 1, started_on: 'web' },
				{ id: 'named', title: 'My plan', updated_at: 200, message_count: 3, started_on: 'computer' },
				{ id: 'old', title: 'Old chat', updated_at: 100, message_count: 2, started_on: 'computer' },
			]);
			const many = Array.from({ length: WEB_CHAT_LIST_MAX + 5 }, (_, i) => ({ id: `s${i}`, title: 't', createdAt: i, updatedAt: i, messages: [1] }));
			const big = webChatList(many, undefined);
			assert.strictEqual(big.total, WEB_CHAT_LIST_MAX + 5);
			assert.strictEqual(big.chats.length, WEB_CHAT_LIST_MAX);
			assert.strictEqual(big.chats[0].id, `s${WEB_CHAT_LIST_MAX + 4}`);
		});

		test('a title never shows the home folder or a key', () => {
			const r = webChatList([{ id: 'a', title: 'Read /Users/someone/notes.md with sk-abcdefghijklmnopqrstuv', createdAt: 1, updatedAt: 1, messages: [1] }], '/Users/someone');
			assert.ok(!r.chats[0].title.includes('/Users/someone') && r.chats[0].title.includes('~/notes.md'), r.chats[0].title);
			assert.ok(!r.chats[0].title.includes('sk-abcdefghijklmnopqrstuv'), r.chats[0].title);
		});

		test('tool blocks of an answer become one line naming the tools (a failed one says so; repeats counted)', () => {
			const text = `Let me look.\n\n${toolBlock('anyagent_get_ticket_data')}\n\n${toolBlock('anyagent_query_workspace_tree')}\n\n${toolBlock('anyagent_query_workspace_tree')}\n\nThe ticket is Todo.\n\n${toolBlock('anyagent_update_ticket', '>\n> **Not run:** this conversation comes from AnyAgent Web')}\n\nDone.`;
			assert.strictEqual(webShortenToolBlocks(text), 'Let me look.\n\n[Tools used: anyagent_get_ticket_data, anyagent_query_workspace_tree x2]\n\nThe ticket is Todo.\n\n[Tools used: anyagent_update_ticket (failed)]\n\nDone.');
			assert.strictEqual(webShortenToolBlocks('No tools here.\n> a plain quote'), 'No tools here.\n> a plain quote');
			// only answers: a user message keeps its text as written
			assert.ok(webChatText('user', toolBlock('x'), undefined).includes('AI Invoking Tool'));
			assert.ok(!webChatText('assistant', toolBlock('x'), undefined).includes('AI Invoking Tool'));
		});

		test('pictures become placeholders, the home folder ~, keys masked, long texts cut with a note', () => {
			const png = `data:image/png;base64,${'iVBORw0KGgo'.repeat(20)}`;
			assert.strictEqual(webImagePlaceholders(`See ![chart of runs](${png}) and ![](file:///a.png "t") and raw ${png} end`), 'See [Image: chart of runs] and [Image] and raw [Image] end');
			assert.strictEqual(webHideHomeFolder('/Users/someone/a and file:///Users/someone/b and /Users/someoneelse', '/Users/someone/'), '~/a and file://~/b and ~else');
			const t = webChatText('assistant', 'key api_key=abcd1234efgh and Bearer abcdefghijklmnop in /Users/someone/x', '/Users/someone');
			assert.ok(!t.includes('abcd1234efgh') && !t.includes('abcdefghijklmnop') && t.includes('~/x'), t);
			const long = webChatText('user', `START${'x'.repeat(WEB_CHAT_TEXT_MAX * 2)}END`, undefined);
			assert.ok(long.length < WEB_CHAT_TEXT_MAX + 200 && long.startsWith('START') && long.endsWith('END') && long.includes('characters not shown here'), String(long.length));
		});

		test('message ids: its own id, else its place in the chat', () => {
			assert.strictEqual(webMessageId({ id: 'abc' }, 3), 'abc');
			assert.strictEqual(webMessageId({}, 3), 'm3');
		});

		test('chat.open sends the newest messages; "Show earlier messages" asks for the ones before; a size cap', () => {
			const msgs: IWebChatMessage[] = Array.from({ length: 50 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', text: `t${i}`, done: true }));
			const first = webChatWindow(msgs, undefined, 30);
			assert.deepStrictEqual([first.messages[0].id, first.messages[29].id, first.messages.length, first.earlier_count], ['m20', 'm49', 30, 20]);
			const earlier = webChatWindow(msgs, 'm20', 30);
			assert.deepStrictEqual([earlier.messages[0].id, earlier.messages[19].id, earlier.messages.length, earlier.earlier_count], ['m0', 'm19', 20, 0]);
			const unknown = webChatWindow(msgs, 'nope', 5);
			assert.deepStrictEqual(unknown.messages.map(m => m.id), ['m45', 'm46', 'm47', 'm48', 'm49']);
			const big: IWebChatMessage[] = Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, role: 'user', text: 'x'.repeat(1000), done: true }));
			const capped = webChatWindow(big, undefined, 30, 3500);
			assert.deepStrictEqual([capped.messages.length, capped.earlier_count], [3, 7]);
			const one = webChatWindow(big, undefined, 30, 10);
			assert.deepStrictEqual([one.messages.length, one.earlier_count], [1, 9]);
			assert.deepStrictEqual(webChatWindow([], undefined), { messages: [], earlier_count: 0 });
		});
	});
});
