/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	AGENT_CENTRAL_SUMMARY_RETRY_MS, AGENT_CENTRAL_SUMMARY_TRIGGER_CHARS, compressionRetryAllowed, IChatSummaryFailure, prepareAgentCentralHistory
} from '../../common/agentCentralCompression.js';
import { webChatSummary, webFolderPath, webMemoryChangeLines, webMemorySource } from '../../common/agentCentralWebChat.js';
import { chatSearchKeywords, searchChatHistory } from '../../common/agentChatHistorySearch.js';
import { buildMemoryPromptBlock, describeMemoryChange, IMemoryChange, IMemoryFileAccess, MemoryFolderStore, parseChatSource, planMemoryUndo } from '../../common/agentMemory.js';
import {
	buildCleanupRequest, describeCleanupSuggestion, findMemoryMentions, findNearDuplicateNames, findStaleMentions, namesNearlySame, needsCleanupSuggestion, parseCleanupSuggestions
} from '../../common/agentMemoryCheck.js';

/*
 * CI-162 (memory phase P3): Undo of a memory change, the chat history search (ANYAG-0708), the retry backoff of a
 * failed chat compression, "Check memories" (stale mentions, near-duplicate names, the AI's clean-up suggestion) and
 * the web parts (summary divider info, folder without the home folder).
 */
suite('CI-162 memory P3', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function mapFiles() {
		const map = new Map<string, string>();
		const files: IMemoryFileAccess = {
			async readText(f) { return map.get(f.path); },
			async writeText(f, t) { map.set(f.path, t); },
			async delete(f) { map.delete(f.path); },
			async listFileNames(dir) { const p = `${dir.path}/`; return [...map.keys()].filter(k => k.startsWith(p) && !k.slice(p.length).includes('/')).map(k => k.slice(p.length)); }
		};
		return { map, files };
	}

	// ------------------------------------------------------------------ undo
	test('planMemoryUndo: added -> delete, updated / deleted -> write the old file; refused when changed since', () => {
		assert.deepStrictEqual(planMemoryUndo({ name: 'a', done: 'added', after: 'A1\n' }, 'A1'), { ok: true, action: 'delete' });
		assert.match((planMemoryUndo({ name: 'a', done: 'added', after: 'A1' }, 'A2') as { error: string }).error, /was changed again after this/);
		assert.match((planMemoryUndo({ name: 'a', done: 'added', after: 'A1' }, undefined) as { error: string }).error, /already gone/);
		assert.deepStrictEqual(planMemoryUndo({ name: 'a', done: 'updated', before: 'OLD', after: 'NEW' }, 'NEW\r\n'), { ok: true, action: 'write', text: 'OLD' });
		assert.strictEqual(planMemoryUndo({ name: 'a', done: 'updated', before: 'OLD', after: 'NEW' }, 'NEWER').ok, false);
		assert.strictEqual(planMemoryUndo({ name: 'a', done: 'updated', before: 'OLD', after: 'NEW' }, undefined).ok, false);
		assert.match((planMemoryUndo({ name: 'a', done: 'updated', after: 'NEW' }, 'NEW') as { error: string }).error, /old text .* was not kept/);
		assert.deepStrictEqual(planMemoryUndo({ name: 'a', done: 'deleted', before: 'OLD' }, undefined), { ok: true, action: 'write', text: 'OLD' });
		assert.match((planMemoryUndo({ name: 'a', done: 'deleted', before: 'OLD' }, 'X') as { error: string }).error, /exists again/);
		assert.strictEqual(describeMemoryChange({ scope: 'user', done: 'added' }), 'added to Shared memory');
		assert.strictEqual(describeMemoryChange({ scope: 'workspace', done: 'deleted' }), 'deleted from Workspace memory');
	});

	test('the store keeps the old / new file of each write, and undo resyncs MEMORY.md', async () => {
		const { map, files } = mapFiles();
		const store = new MemoryFolderStore('workspace', URI.file('/ws/.agents/memory'), files, () => new Date(2026, 11, 14, 9, 0, 0));
		const add = await store.write({ action: 'add', name: 'report-day', description: 'Reports on Friday', type: 'decision', body: 'Friday.' });
		assert.ok(add.ok && add.before === undefined && add.after === map.get('/ws/.agents/memory/report-day.md'));
		const up = await store.write({ action: 'update', name: 'report-day', description: 'Reports on Monday', body: 'Monday.' });
		assert.ok(up.ok && add.ok && up.before === add.after);
		if (!up.ok || !add.ok) { return; }
		assert.ok((await store.undo({ name: 'report-day', done: 'updated', before: up.before, after: up.after })).ok);
		assert.match(map.get('/ws/.agents/memory/MEMORY.md')!, /— Reports on Friday/);
		assert.doesNotMatch(map.get('/ws/.agents/memory/MEMORY.md')!, /Monday/);
		const refused = await store.undo({ name: 'report-day', done: 'updated', before: up.before, after: up.after });
		assert.strictEqual(refused.ok, false, 'a second undo of the same change is refused (the file is no longer what it left)');
	});

	test('the prompt block tells the AI to save noticed preferences itself (with Undo) and to search earlier chats', () => {
		const block = buildMemoryPromptBlock(true, []);
		assert.match(block, /6\. When you notice a lasting preference .* save it yourself with anyagent_memory_write without asking/);
		assert.match(block, /"Memory updated" line with an Undo button/);
		assert.match(block, /7\. When the user refers to an earlier chat .* anyagent_search_chat_history/);
		const off = buildMemoryPromptBlock(false, []);
		assert.doesNotMatch(off, /save it yourself|anyagent_search_chat_history/);
	});

	// ------------------------------------------------------------------ search
	const T = Date.parse('2026-12-10T10:00:00');
	const chats = [
		{ id: 's1', title: 'Invoice workflow plan', createdAt: T, updatedAt: T + 1000, messages: [{ role: 'user', content: 'Let us plan the invoice workflow with a Friday deadline.' }, { role: 'assistant', content: 'Sure. The INVOICE flow has three steps.\n\n> **AI Invoking Tool:** `anyagent_get_ticket_data`\n>\n> **Parameters:**\n> ```json\n> {"secret":"tooldetail-zebra"}\n> ```\n> **Tool Completed Successfully**\n\nDone.' }] },
		{ id: 's2', title: 'Colours', customTitle: 'My colour chat', createdAt: T + 5000, updatedAt: T + 6000, messages: [{ role: 'user', content: 'My favourite test colour is teal-42.' }, { role: 'assistant', content: 'Noted: teal-42.' }] },
		{ id: 's3', title: 'Current chat about invoices', createdAt: T + 9000, updatedAt: T + 9000, messages: [{ role: 'user', content: 'invoice workflow again' }] },
		{ id: 's4', title: 'Empty', createdAt: T, updatedAt: T, messages: [] }
	];

	test('search: all keywords (any case), the current and empty chats left out, snippets around the match', () => {
		const r = searchChatHistory(chats, 'Invoice WORKFLOW', { excludeId: 's3' });
		assert.strictEqual(r.match, 'all');
		assert.strictEqual(r.searched_chats, 2);
		assert.deepStrictEqual(r.results.map(x => x.chat_id), ['s1']);
		const hit = r.results[0];
		assert.strictEqual(hit.chat_title, 'Invoice workflow plan');
		assert.strictEqual(hit.messages, 2);
		assert.match(hit.date, /^2026-12-10 \d\d:\d\d$/);
		assert.deepStrictEqual([...hit.matched], ['invoice', 'workflow']);
		assert.ok(hit.snippets.length >= 1 && hit.snippets.length <= 3);
		assert.match(hit.snippets[0], /^User: Let us plan the invoice workflow/);
		assert.ok(!hit.snippets.join(' ').includes('tooldetail-zebra'), 'tool call details are not searched or shown');
		// without exclude the current one is found too, newest first
		assert.deepStrictEqual(searchChatHistory(chats, 'invoice workflow').results.map(x => x.chat_id), ['s3', 's1']);
	});

	test('search: the user\'s chat name counts; misses; some-keyword fallback; limit; keywords', () => {
		assert.deepStrictEqual(searchChatHistory(chats, 'colour chat').results.map(x => x.chat_id), ['s2']);
		const miss = searchChatHistory(chats, 'kangaroo');
		assert.deepStrictEqual([miss.match, miss.results.length], ['none', 0]);
		const some = searchChatHistory(chats, 'teal-42 kangaroo');
		assert.deepStrictEqual([some.match, some.results.map(x => x.chat_id)], ['some', ['s2']]);
		assert.strictEqual(searchChatHistory(chats, 'invoice', { limit: 1 }).results.length, 1);
		assert.strictEqual(searchChatHistory(chats, 'tooldetail-zebra').results.length, 0);
		assert.deepStrictEqual(chatSearchKeywords('What did we say about the "Friday deadline" Invoice?'), ['say', 'friday deadline', 'invoice']);
		assert.deepStrictEqual(chatSearchKeywords('the'), ['the']);
		const long = 'x'.repeat(300) + ' needle ' + 'y'.repeat(300);
		const snip = searchChatHistory([{ id: 'l', title: 'L', updatedAt: T, messages: [{ role: 'user', content: long }] }], 'needle').results[0].snippets[0];
		assert.ok(snip.startsWith('User: ...') && snip.endsWith('...') && snip.length < 220, snip);
	});

	// ------------------------------------------------------------------ backoff
	test('backoff: after a failed compression, no retry for 10 minutes or 5 sends; the failure note stays', async () => {
		const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `m${i} ` + 'x'.repeat(1200) }));
		const now = 1_000_000_000;
		// the failed answer is message 31 (an AI answer); the next sends are the user messages after it
		const failure: IChatSummaryFailure = { beforeIndex: 31, error: 'HTTP 500', at: now - 60_000 };
		assert.strictEqual(compressionRetryAllowed(undefined, msgs(40), now), true);
		assert.strictEqual(compressionRetryAllowed({ beforeIndex: 30, error: 'old failure without time' }, msgs(40), now), true);
		assert.strictEqual(compressionRetryAllowed(failure, msgs(32), now), false, '1st send after the failure');
		assert.strictEqual(compressionRetryAllowed(failure, msgs(38), now), false, '4th send');
		assert.strictEqual(compressionRetryAllowed(failure, msgs(40), now), true, '5th send');
		assert.strictEqual(compressionRetryAllowed(failure, msgs(32), now - 60_000 + AGENT_CENTRAL_SUMMARY_RETRY_MS), true, '10 minutes later');

		let calls = 0;
		const summarize = async () => { calls++; return 'S'; };
		const long = msgs(Math.ceil(AGENT_CENTRAL_SUMMARY_TRIGGER_CHARS / 1200) + 10);
		const f2: IChatSummaryFailure = { beforeIndex: long.length - 1, error: 'HTTP 500', at: now - 1000 };
		const skipped = await prepareAgentCentralHistory(long, undefined, summarize, CancellationToken.None, {}, { failure: f2, now });
		assert.deepStrictEqual([calls, skipped.skipped, skipped.summary, skipped.error], [0, true, undefined, undefined]);
		assert.ok(skipped.history.length > 0 && skipped.history.length <= 32);
		const retried = await prepareAgentCentralHistory(long, undefined, summarize, CancellationToken.None, {}, { failure: f2, now: now + AGENT_CENTRAL_SUMMARY_RETRY_MS });
		assert.strictEqual(calls, 1);
		assert.strictEqual(retried.summary?.text, 'S');
	});

	// ------------------------------------------------------------------ Check memories
	test('stale mentions: ticket IDs and templates that no longer exist are flagged in plain words', () => {
		assert.deepStrictEqual(findMemoryMentions('See ANYAG-0123 and DEMO-0000; use the template "Weekly Report" or `Bug Report` template. Not CI-160.'), { tickets: ['ANYAG-0123', 'DEMO-0000'], templates: ['Weekly Report', 'Bug Report'] });
		const problems = findStaleMentions([
			{ scope: 'workspace', name: 'tracker', description: 'Issues go to ANYAG-0123', body: 'Also ANYAG-0001. Use template "Weekly Report".' },
			{ scope: 'user', name: 'ok', description: 'Nothing', body: 'Plain.' }
		], { isWorkspaceCode: c => c === 'ANYAG', ticketExists: id => id === 'ANYAG-0001', templateExists: n => n.toLowerCase() === 'task', ticketsComplete: true });
		assert.deepStrictEqual(problems.map(p => p.text), ['Mentions ANYAG-0123, which no longer exists.', 'Mentions the template "Weekly Report", which no longer exists.']);
		assert.deepStrictEqual(problems.map(p => [p.scope, p.name, p.kind]), [['workspace', 'tracker', 'ticket'], ['workspace', 'tracker', 'template']]);
		const partial = findStaleMentions([{ scope: 'user', name: 'x', description: '', body: 'ANYAG-0999' }], { isWorkspaceCode: c => c === 'ANYAG', ticketExists: () => false, templateExists: () => true, ticketsComplete: false });
		assert.match(partial[0].text, /was not found \(not every ticket could be searched\)/);
	});

	test('stale mentions: only CODE-1234 with a known workspace code is a ticket ID (ISO-8601, UTF-8000 are never flagged)', () => {
		const lookup = { isWorkspaceCode: (c: string) => ['ANYAG', 'FINDJ', 'DEMOW'].includes(c), ticketExists: (id: string) => id === 'FINDJ-3436', templateExists: () => true, ticketsComplete: true };
		const problems = findStaleMentions([{ scope: 'user', name: 'dates', description: 'Dates in ISO-8601', body: 'Files are UTF-8000 encoded, see RFC-3339, FINDJ-3436, DEMOW-0042 and ANYAG-0123.' }], lookup);
		assert.deepStrictEqual(problems.map(p => p.mention), ['DEMOW-0042', 'ANYAG-0123']);
		assert.deepStrictEqual(findStaleMentions([{ scope: 'user', name: 'x', description: 'ISO-8601', body: 'UTF-8000' }], lookup), []);
	});

	test('near-duplicate names and when a clean-up suggestion is asked', () => {
		assert.ok(namesNearlySame('reply-in-english', 'reply-english'));
		assert.ok(namesNearlySame('short-answers', 'answers-short'));
		assert.ok(namesNearlySame('weekly-report-day', 'weekly-reports-day'));
		assert.ok(!namesNearlySame('reply-in-english', 'report-day'));
		assert.ok(!namesNearlySame('ticket-prefix', 'ticket-owner'));
		assert.deepStrictEqual(findNearDuplicateNames(['reply-in-english', 'report-day', 'reply-english', 'use-english-replies']), [['reply-english', 'reply-in-english']]);
		assert.deepStrictEqual(needsCleanupSuggestion(3, []).needed, false);
		assert.match(needsCleanupSuggestion(201, []).reason, /201 lines \(more than 200/);
		assert.match(needsCleanupSuggestion(2, [['a-b', 'a-b-c']]).reason, /nearly the same name: a-b \/ a-b-c/);
		const req = buildCleanupRequest('User memory', [{ name: 'a', description: 'd', type: 'fact', updated: 'u', body: 'z'.repeat(700) }], 'why');
		assert.match(req, /=== User memory \(1 memories\) ===\nWhy a suggestion is asked: why/);
		assert.ok(req.includes('z'.repeat(600) + ' [...]') && !req.includes('z'.repeat(601)));
	});

	test('the AI\'s clean-up suggestion: only usable items (existing names, a text, no secret), JSON in a code block works', () => {
		const known = ['reply-in-english', 'reply-english', 'report-day', 'old-note'];
		const reply = 'Here it is:\n```json\n' + JSON.stringify([
			{ action: 'merge', names: ['reply-in-english', 'reply-english'], into: 'reply-in-english', description: 'Reply in English', type: 'preference', body: 'Always reply in English.', reason: 'same thing' },
			{ action: 'delete', name: 'old-note', reason: 'outdated' },
			{ action: 'delete', name: 'unknown-name' },
			{ action: 'merge', names: ['report-day'], into: 'x', body: 'one name only' },
			{ action: 'merge', names: ['report-day', 'old-note'], into: 'r', body: 'already used old-note' },
			{ action: 'merge', names: ['report-day', 'reply-english'], into: 'k', body: 'token: sk-proj-ABCDEFGHIJKLMNOPQRSTUV' }
		]) + '\n```';
		const s = parseCleanupSuggestions(reply, known);
		assert.deepStrictEqual(s.map(x => [x.id, x.action]), [[1, 'merge'], [2, 'delete']]);
		assert.strictEqual(describeCleanupSuggestion(s[0]), 'Merge reply-in-english, reply-english into "reply-in-english": same thing');
		assert.strictEqual(describeCleanupSuggestion(s[1]), 'Delete old-note: outdated');
		assert.deepStrictEqual(parseCleanupSuggestions('[]', known), []);
		assert.throws(() => parseCleanupSuggestions('I think you should merge them.', known), /did not reply with a list/);
		// "into" may not overwrite a memory outside the merge
		assert.deepStrictEqual(parseCleanupSuggestions(JSON.stringify([{ action: 'merge', names: ['reply-english', 'old-note'], into: 'report-day', body: 'x' }]), known), []);
	});

	// ------------------------------------------------------------------ web
	test('web: the summary divider info goes after the last covered message; folders hide the home folder', () => {
		const messages = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }];
		assert.deepStrictEqual(webChatSummary(messages, { text: 'S', coveredCount: 2, updatedAt: 5 }, 'Earlier messages are summarized for the AI', undefined), { divider_text: 'Earlier messages are summarized for the AI', text: 'S', covered_count: 2, after_message_id: 'm2', updated_at: 5 });
		assert.strictEqual(webChatSummary(messages, undefined, 'x', undefined), undefined);
		assert.strictEqual(webChatSummary(messages, { text: ' ', coveredCount: 2, updatedAt: 1 }, 'x', undefined), undefined);
		assert.strictEqual(webChatSummary([{}, {}], { text: 'S', coveredCount: 2, updatedAt: 1 }, 'x', undefined), undefined);
		assert.strictEqual(webFolderPath('/Users/demo/.anyagent/memory', '/Users/demo'), '~/.anyagent/memory');
		assert.strictEqual(webFolderPath('/Users/demo2/x', '/Users/demo'), '/Users/demo2/x');
		assert.strictEqual(webFolderPath('/data/ws/.agents/memory', '/Users/demo/'), '/data/ws/.agents/memory');
		assert.strictEqual(webMemorySource('Agent Central chat "Plan" 2026-12-14 (session: session_1)', parseChatSource), 'Chat "Plan" 2026-12-14');
		assert.strictEqual(webMemorySource('', parseChatSource), 'Unknown');
	});

	test('web: the "Memory updated" lines of an answer (words of the desktop line, no file text)', () => {
		assert.strictEqual(webMemoryChangeLines(undefined, describeMemoryChange), undefined);
		assert.strictEqual(webMemoryChangeLines([], describeMemoryChange), undefined);
		const changes: IMemoryChange[] = [
			{ scope: 'user', folder: '/u', name: 'no-tables', done: 'added', after: 'A', at: 1 },
			{ scope: 'workspace', folder: '/w', name: 'report-day', done: 'updated', before: 'OLD', after: 'NEW', at: 2, undone: true }
		];
		const lines = webMemoryChangeLines(changes, describeMemoryChange);
		assert.deepStrictEqual(lines, [
			{ index: 0, name: 'no-tables', scope: 'user', done: 'added', detail: 'added to Shared memory', undone: false },
			{ index: 1, name: 'report-day', scope: 'workspace', done: 'updated', detail: 'updated in Workspace memory', undone: true }
		]);
		assert.ok(!JSON.stringify(lines).includes('OLD'), 'the old text stays on the computer');
	});
});
