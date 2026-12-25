/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { AgentEffort, EMPTY_ANSWER_NUDGE, IAgentLoopCallbacks, IAgentLoopProvider, IAgentLoopRequest } from '../../common/agentLoop.js';
import { AGENT_WRAP_UP, CARD_CONCLUSION_SYSTEM_PROMPT, NO_PROGRESS_TOOLS_OFF_MESSAGE, NO_PROGRESS_TOOLS_OFF_NOTICE, TOOLS_OFF_MESSAGE } from '../../common/agentLongRun.js';
import { effectiveAiAgentConfig } from '../../common/aiAgentConfig.js';
import { answerLanguageMismatch, answerLanguageOf, answerLanguageRule, decidedAnswerLanguageOf, rewriteRequest, rewriteSystemPrompt } from '../../common/answerLanguage.js';
import { COMPLETION_CHECK_SYSTEM_PROMPT, completionCheckRequest, completionContinueMessage, confirmFalseClaim, falseClaimSentence, parseCompletionVerdict, quoteInAnswer } from '../../common/completionCheck.js';
import { NO_PROGRESS_REMIND_AFTER, NO_PROGRESS_REMINDER, NO_PROGRESS_STALL_AFTER, NoProgressTracker, readRangeOf, RepeatedFileReads } from '../../common/repeatFileReads.js';
import { NOTHING_LEFT_TO_TRY_NOTICE } from '../../common/approachChange.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { runAiAgentCard, STALLED_NOTICE } from '../../browser/aiAgentCardRunner.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';
import { DEMOW_0116_TOOLS } from './fixtures/demow0116Goal.js';

/*
 * UI-187 (ANYAG-0915): a real Agent Central answer (qwen3-coder, own server: no step limit) read the same 4 ranges of one
 * 27461-line file 482 times, answered with a generic English template to a Chinese question, and the completion check
 * quoted its own reasoning as "The answer says ...". Repeated reads are blocked, calls that bring nothing new end the
 * reading, every message AnyAgent adds names the answer language, and a false-claim flag counts only with a real quote.
 */
suite('UI-187 no read loops, answer language, no false corrections', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const FILE = '/proj/src/entityDetailEditor.ts';
	const readResult = (from: number, to: number, total = 27461, path = FILE) => JSON.stringify({ success: true, path, lines: `${from}-${to} of ${total}`, content: Array.from({ length: to - from + 1 }, (_, i) => `${from + i}: const line${from + i} = ${'x'.repeat(60)};`).join('\n') });

	test('read results: the range and path are read from the tool\'s own result', () => {
		assert.deepStrictEqual(readRangeOf(readResult(1290, 1320)), { path: FILE, from: 1290, to: 1320, total: 27461 });
		assert.strictEqual(readRangeOf('{"success": true, "items": []}'), undefined);
	});

	test('a file range already read, or inside one, is not run again; another range or file runs; a whole-file read covers all', () => {
		const r = new RepeatedFileReads(undefined, 'Answer in Chinese (the user\'s language).');
		const read = (args: Record<string, unknown>, step: number, result?: string) => {
			const c = r.check('anyagent_read_file', args, step);
			if (c?.kind !== 'block') {
				r.record('anyagent_read_file', args, result ?? readResult(Number(args.start_line ?? 1), Number(args.end_line ?? 27461)), step, false, true);
			}
			return c;
		};
		assert.strictEqual(read({ path: FILE, start_line: 27400, end_line: 27461 }, 1), undefined);
		const again = read({ path: FILE, start_line: 27400, end_line: 27461 }, 2);
		assert.ok(again?.kind === 'block');
		assert.match(again!.text, /^Not run again: you already read lines 27400-27461 of \/proj\/src\/entityDetailEditor\.ts .* at step 1 of this answer/);
		assert.match(again!.text, /Use the earlier result and go on with the task; do not read it again\. Answer in Chinese \(the user's language\)\.$/);
		// 27440-... (to the end) is inside 27400-27461
		assert.ok(read({ path: FILE, start_line: 27440 }, 3), 'a range inside one already read');
		assert.ok(read({ path: FILE, start_line: 27440, end_line: 99999 }, 3), 'an end past the file is the file end');
		// 1290-1320 then 1293-1300 (inside) and 1293-1330 (not inside)
		assert.strictEqual(read({ path: FILE, start_line: 1290, end_line: 1320 }, 4), undefined);
		assert.ok(read({ path: FILE, start_line: 1293, end_line: 1300 }, 5));
		assert.strictEqual(read({ path: FILE, start_line: 1293, end_line: 1330 }, 6), undefined);
		assert.strictEqual(read({ path: '/proj/other.ts', start_line: 1290, end_line: 1320 }, 7, readResult(1290, 1320, 2000, '/proj/other.ts')), undefined, 'another file runs');
		// a whole small file covers every range
		const small = '/proj/small.ts';
		assert.strictEqual(read({ path: small }, 8, readResult(1, 120, 120, small)), undefined);
		const inside = read({ path: small, start_line: 30, end_line: 60 }, 9);
		assert.ok(inside?.kind === 'block' && /the whole file/.test(inside.text));
		// a symbol read is matched by its exact arguments
		assert.strictEqual(r.check('anyagent_read_file', { path: small, symbol: 'f' }, 10), undefined);
	});

	test('a change call makes earlier reads stale (the file may have changed): the read runs again', () => {
		const r = new RepeatedFileReads();
		r.record('anyagent_read_file', { path: FILE, start_line: 1, end_line: 10 }, readResult(1, 10), 1, false, true);
		assert.ok(r.check('anyagent_read_file', { path: FILE, start_line: 1, end_line: 10 }, 2));
		r.record('anyagent_edit_file', { path: FILE }, '{"success": true}', 3, false, false);
		assert.strictEqual(r.check('anyagent_read_file', { path: FILE, start_line: 1, end_line: 10 }, 4), undefined);
	});

	test('search_files and list_files with the same arguments are not run again (never a third time); a failed read is not counted', () => {
		const r = new RepeatedFileReads();
		const args = { query: 'readRunLog', folder: '/proj' };
		r.record('anyagent_search_files', args, '{"success": true, "matches": ["a:1: x"]}', 1, false, true);
		for (let i = 0; i < 3; i++) {
			const c = r.check('anyagent_search_files', { folder: '/proj', query: 'readRunLog' }, 2 + i);
			assert.ok(c?.kind === 'block' && /anyagent_search_files with the same arguments at step 1/.test(c.text));
		}
		assert.strictEqual(r.check('anyagent_search_files', { query: 'other', folder: '/proj' }, 5), undefined);
		r.record('anyagent_list_files', { folder: '/proj' }, '{"success": false, "error": "no folder"}', 6, true, true);
		assert.strictEqual(r.check('anyagent_list_files', { folder: '/proj' }, 7), undefined);
	});

	test('a read whose earlier result was shortened since is read again, with a note; while it is whole it is blocked', () => {
		const r = new RepeatedFileReads({ keepRecent: 2, maxChars: 100 });
		const args = { path: FILE, start_line: 1290, end_line: 1320 };
		r.record('anyagent_read_file', args, readResult(1290, 1320), 1, false, true);
		const c1 = r.check('anyagent_read_file', args, 2);
		assert.ok(c1?.kind === 'block', 'still in the newest results: blocked');
		r.record('anyagent_get_ticket_data', { ticket_id: 'X' }, '{}', 3, false, true);
		const c2 = r.check('anyagent_read_file', args, 4);
		assert.ok(c2?.kind === 'reread', JSON.stringify(c2));
		assert.match(c2!.text, /earlier result was shortened to save room, so it was read again\. Take what you need from it now and go on with the task/);
		r.record('anyagent_read_file', args, readResult(1290, 1320), 4, false, true);
		assert.strictEqual(r.check('anyagent_read_file', args, 5)?.kind, 'block', 'the new copy is whole');
		r.record('anyagent_get_ticket_data', { ticket_id: 'Y' }, '{}', 6, false, true);
		assert.strictEqual(r.check('anyagent_read_file', args, 7)?.kind, 'reread', 'shortened once more');
	});

	test('the real case: 482 reads of 4 ranges run only 4 times', () => {
		const r = new RepeatedFileReads();
		const ranges = [[1290, 1320], [27440, undefined], [27400, 27461], [1293, undefined]] as const;
		let ran = 0;
		for (let i = 0; i < 482; i++) {
			const [from, to] = ranges[i % 4];
			const args = { path: FILE, start_line: from, ...(to ? { end_line: to } : {}) };
			const c = r.check('anyagent_read_file', args, 27 + i);
			if (!c) {
				ran++;
				// the tool cuts a read without an end at its limits (here: 400 lines)
				r.record('anyagent_read_file', args, readResult(from, to ?? Math.min(27461, from + 399)), 27 + i, false, true);
			}
		}
		assert.strictEqual(ran, 4);
	});

	test('calls in a row with nothing new: a note at 3, a stall at 6; something new starts over', () => {
		assert.strictEqual(NO_PROGRESS_REMIND_AFTER, 3);
		assert.strictEqual(NO_PROGRESS_STALL_AFTER, 6);
		const t = new NoProgressTracker();
		assert.strictEqual(t.onResult('anyagent_read_file', 'A', false), undefined, 'new');
		assert.strictEqual(t.onResult('anyagent_read_file', 'A', false), undefined, 'same result: 1');
		assert.strictEqual(t.onResult('anyagent_read_file', 'blocked', true), undefined, '2');
		assert.strictEqual(t.onResult('anyagent_read_file', 'A', false), 'remind', '3');
		assert.strictEqual(t.onResult('anyagent_read_file', 'A', false), undefined, '4');
		assert.strictEqual(t.onResult('anyagent_read_file', 'A', false), undefined, '5');
		assert.strictEqual(t.stalled, false);
		assert.strictEqual(t.onResult('anyagent_read_file', 'A', false), 'stalled', '6');
		assert.strictEqual(t.stalled, true);
		const u = new NoProgressTracker();
		u.onResult('x', 'A', true);
		u.onResult('x', 'A', true);
		assert.strictEqual(u.onResult('x', 'B', false), undefined);
		assert.strictEqual(u.repeatsInARow, 0, 'a new result starts over');
		assert.match(NO_PROGRESS_REMINDER, /^You have enough to answer; answer now\./);
	});

	const KEY = 'sk-test-secret-key-1234567890';
	const own: IAgentLoopProvider = { providerId: 'custom-openai', model: 'qwen3-coder', apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' };
	const tools = [{ name: 'anyagent_read_file', description: 'read', inputSchema: { type: 'object', properties: {} } }];
	const req = (over: Partial<IAgentLoopRequest> = {}): IAgentLoopRequest => ({ provider: own, systemPrompt: 'SYS', userMessage: 'Q', tools, effort: 'default' as AgentEffort, maxSteps: Number.POSITIVE_INFINITY, ...over });
	const msgs = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]);

	const once = (stalled: () => boolean): IAgentLoopCallbacks['noProgress'] => {
		let changed = 0;
		return { once: true, repeated: () => stalled() ? ['anyagent_read_file (6 times)'] : undefined, restart: () => { changed++; assert.strictEqual(changed, 1, 'one change of approach'); } };
	};

	test('engine (Agent Central): a stall changes the approach once; the second one turns the tools off with a message in the answer language; the run says it stalled', async () => {
		let calls = 0;
		const transport = new FakeLlmTransport(r => r.body.tools ? { tools: [{ name: 'anyagent_read_file', args: { path: 'a' } }] } : { text: '\u7b54\u6848' });
		const notices: string[] = [];
		const callbacks: IAgentLoopCallbacks = { invokeTool: async () => ({ text: 'same' }), noProgress: once(() => ++calls >= 3), onEvent: e => { if (e.kind === 'notice') { notices.push(e.text); } } };
		const result = await runAgentLoop(transport, req({ languageRule: 'Answer in Chinese (the user\'s language).', longRun: { progressTranscript: { maxChars: 4000, recentResults: 2, recentResultChars: 200, olderResultChars: 50 } } }), callbacks, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.stalled, true);
		assert.strictEqual(result.finalText, '\u7b54\u6848');
		assert.ok(notices.includes(NO_PROGRESS_TOOLS_OFF_NOTICE));
		const last = transport.requests[transport.requests.length - 1];
		assert.strictEqual(last.body.tools, undefined, 'no tools in the request after the second stall');
		assert.strictEqual(msgs(last).filter(m => m.role === 'user' && String(m.content).startsWith('CHANGE YOUR APPROACH')).length, 1);
		assert.strictEqual(String(msgs(last).at(-1)!.content), `${NO_PROGRESS_TOOLS_OFF_MESSAGE} Answer in Chinese (the user's language).`);
		assert.ok(result.progress?.recent, 'what was read is kept for a conclusion call');
	});

	test('engine: a model that still asks for tools after they were turned off is not run again; the run ends at once', async () => {
		let ran = 0;
		let stall = false;
		const transport = new FakeLlmTransport(() => ({ tools: [{ name: 'anyagent_read_file', args: { path: 'a' } }] }));
		const result = await runAgentLoop(transport, req(), { invokeTool: async () => { ran++; if (ran >= 3) { stall = true; } return { text: 'same' }; }, noProgress: once(() => stall) }, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.stalled, true);
		assert.strictEqual(ran, 4, 'the call after the change of approach; none after the tools were turned off');
		assert.strictEqual(transport.requests.length, 5);
	});

	test('engine: the wrap-up, the tools-off step and the empty-answer nudge end with the language rule', async () => {
		const rule = 'Answer in Chinese (the user\'s language).';
		const t1 = new FakeLlmTransport((_r, n) => n < 9 ? { tools: [{ name: 'anyagent_read_file', args: { path: `f${n}` } }] } : { text: '\u597d' });
		await runAgentLoop(t1, req({ maxSteps: 10, languageRule: rule, longRun: { wrapUp: { ...AGENT_WRAP_UP, toolsOffAtStepsLeft: 3 } } }), { invokeTool: async c => ({ text: JSON.stringify(c.args) }) }, CancellationToken.None);
		const all = t1.requests.flatMap(r => msgs(r).filter(m => m.role === 'user').map(m => String(m.content)));
		assert.ok(all.some(m => m.startsWith('You are close to your step limit') && m.endsWith(rule)), 'wrap-up');
		assert.ok(all.some(m => m === `${TOOLS_OFF_MESSAGE} ${rule}`), 'tools off');
		const t2 = new FakeLlmTransport([{ tools: [{ name: 'anyagent_read_file', args: {} }] }, { text: '' }, { text: '\u597d' }]);
		await runAgentLoop(t2, req({ languageRule: rule }), { invokeTool: async () => ({ text: 'x' }) }, CancellationToken.None);
		assert.strictEqual(String(msgs(t2.requests[2]).at(-1)!.content), `${EMPTY_ANSWER_NUDGE} ${rule}`);
	});

	test('language: from the newest user message (UI-185 counting); a clear mismatch only; the rewrite keeps facts', () => {
		// allow-any-unicode-next-line
		const zh = '分析这两个 AI Agent 卡片的意图，检查代码和运行日志，这个模型能不能完成任务？给出计划。';
		assert.strictEqual(answerLanguageOf(zh), 'Chinese');
		assert.strictEqual(answerLanguageRule(zh), 'Answer in Chinese (the user\'s language).');
		assert.strictEqual(answerLanguageRule('What did I do lately?'), 'Answer in English (the user\'s language).');
		assert.strictEqual(answerLanguageRule('123'), 'Answer in the language of the user\'s message.');
		assert.strictEqual(answerLanguageMismatch(zh, '### Analysis of the Intent and Strategy\n1. The agent cards aim to build a reader component.'), 'Chinese');
		// allow-any-unicode-next-line
		assert.strictEqual(answerLanguageMismatch(zh, '结论：qwen3-coder 能完成。entityDetailEditor.ts 第 1290-1320 行读取 readRunLog() 的结果，DEMOW-0116 的两张卡片都在 /Custom 下。'), undefined, 'Chinese with code names is fine');
		assert.strictEqual(answerLanguageMismatch(zh, 'OK.'), undefined, 'too short to tell');
		// allow-any-unicode-next-line
		assert.strictEqual(answerLanguageMismatch('What did I do lately?', '你最近修改了 DEMOW-0116 的两张卡片，并且运行了三次工作流，全部成功。下一步建议检查第二张卡片的模型设置是否正确。'), 'English');
		assert.match(rewriteSystemPrompt('Chinese'), /rewrite an answer into Chinese.*keep every fact, number, name, ticket ID, file path, code and markdown exactly/);
		assert.match(rewriteRequest('Chinese', zh, 'ANSWER-X'), /=== THE ANSWER TO REWRITE ===\nANSWER-X\n\nRewrite the answer in Chinese now\.$/);
	});

	test('completion check: the claim is quoted word for word; wrong_language is reported; the correction names the language', () => {
		assert.match(COMPLETION_CHECK_SYSTEM_PROMPT, /copy that sentence of the answer word for word into "false_claim" \(never your own words\)/);
		assert.match(COMPLETION_CHECK_SYSTEM_PROMPT, /"wrong_language"/);
		assert.ok(COMPLETION_CHECK_SYSTEM_PROMPT.length < 1100, `${COMPLETION_CHECK_SYSTEM_PROMPT.length}`);
		assert.deepStrictEqual(parseCompletionVerdict('{"done": true, "missing": "", "reason": "r", "false_claim": "", "wrong_language": true}'), { done: true, missing: '', reason: 'r', wrongLanguage: true });
		assert.match(completionCheckRequest({ goal: 'G', answer: 'A', did: 'D', language: 'Chinese' }), /=== ANSWER LANGUAGE ===\nChinese \(the user's language\)\n\n=== FINAL ANSWER ===/);
		assert.ok(!completionCheckRequest({ goal: 'G', answer: 'A', did: 'D' }).includes('ANSWER LANGUAGE'));
		assert.match(completionContinueMessage({ done: false, missing: '', reason: '', falseClaim: 'I added the card.' }, true, 'Answer in Chinese (the user\'s language).'), /Do not try the change again unless the user's latest message asks for it\. Answer in Chinese \(the user's language\)\.$/);
		assert.match(completionContinueMessage({ done: false, missing: 'x', reason: '' }, true, 'Answer in Chinese (the user\'s language).'), /Answer in Chinese \(the user's language\)\.$/);
	});

	test('a false-claim flag counts only when its quote is in the answer and no successful change backs it', () => {
		const answer = 'Summary:\n\nI **added** the second   AI Agent card to DEMOW-0116.\nNothing else changed.';
		assert.ok(quoteInAnswer('"I added the second AI Agent card to DEMOW-0116."', answer), 'whitespace, markdown, quotes and the full stop do not matter');
		assert.ok(quoteInAnswer('i added the second ai agent card to demow-0116', answer), 'case-insensitive');
		const judge = 'The agent claimed it implemented or modified code files, but the run log shows only file reads';
		assert.ok(!quoteInAnswer(judge, 'I changed nothing; I only read the files.'), 'the judge\'s own reasoning');
		const v = { done: false, missing: 'correct the claim', reason: 'r', falseClaim: judge };
		const ignored = confirmFalseClaim(v, 'I changed nothing; I only read the files.', { succeeded: 0, failed: 0 });
		assert.deepStrictEqual(ignored, { verdict: { done: true, missing: '', reason: 'r' }, ignored: true });
		const real = { done: false, missing: '', reason: 'r', falseClaim: 'I added the second AI Agent card to DEMOW-0116' };
		assert.strictEqual(confirmFalseClaim(real, answer, { succeeded: 0, failed: 1 }).verdict, real, 'quoted, and the change failed');
		assert.strictEqual(confirmFalseClaim(real, answer, { succeeded: 0, failed: 0 }).verdict, real, 'quoted, and no change was made');
		assert.strictEqual(confirmFalseClaim(real, answer, { succeeded: 1, failed: 0 }).ignored, true, 'backed by a change that succeeded');
		assert.strictEqual(confirmFalseClaim(real, answer, { succeeded: 1, failed: 1 }).ignored, false, 'one change failed: the claim may be about it');
	});

	// ----- the AI Agent card (same loop engine, same rules) -----

	const cred: IAgentCredential = { id: 'c1', name: 'Own', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['qwen3-coder'] };
	const isCheck = (r: IRecordedRequest) => String(msgs(r)[0].content) === COMPLETION_CHECK_SYSTEM_PROMPT;
	async function runCard(replies: (r: IRecordedRequest, i: number) => ScriptedReply, invoke?: () => IToolResult, goal = 'Say whether the reader works.', rules = '') {
		const transport = new FakeLlmTransport(replies);
		const reads: string[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'qwen3-coder', credentialId: 'c1' }), getApiKey: async () => 'key-of-test' } as unknown as IAgentCredentialService,
			transport,
			checkCompletion: true,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {} } } }),
				invokeTool: async (): Promise<IToolResult> => invoke?.() ?? ({ content: [{ kind: 'text', value: '{"success": true}' }] })
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context: { allowedFolders: ['/proj'], permissions: ['files.read'], who: 'This AI Agent', whereToAdd: 'the card' },
				run: async (toolId: string, args: Record<string, unknown>) => {
					reads.push(`${toolId} ${JSON.stringify(args)}`);
					return { text: toolId === 'anyagent_read_file' ? readResult(Number(args.start_line ?? 1), Number(args.end_line ?? 40), 27461, String(args.path)) : '{"success": true, "items": []}', isError: false };
				}
			}
		}, {
			config: effectiveAiAgentConfig({}, { agentTools: [...DEMOW_0116_TOOLS], agentFolders: ['/proj'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'qwen3-coder' }),
			cardLabel: 'AI Agent',
			cardKey: `/ws/DEMOW-0116#agent-${Math.random()}`,
			ticket: { id: 'DEMOW-0116', title: 'Reader', path: '/DEMOW-0116', folder: '/ws/DEMOW-0116' },
			workspace: { folder: '/ws', code: 'DEMOW' },
			goal,
			instructions: rules,
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None
		});
		return { record, transport, reads, checks: transport.requests.filter(isCheck) };
	}

	test('AI Agent card: a judge flag whose quote is not in the answer gives no notice and no correction round', async () => {
		let a = 0;
		const { record, checks } = await runCard(r => isCheck(r)
			? { text: JSON.stringify({ done: false, missing: '', reason: 'r', false_claim: 'The agent claimed it implemented or modified code files, but the run log shows only file reads' }) }
			: (a++ === 0 ? { tools: [{ name: 'anyagent_read_file', args: { path: FILE, start_line: 1, end_line: 40 } }] } : { text: 'The reader works; I changed nothing.' }));
		assert.strictEqual(checks.length, 1, 'no second round');
		assert.strictEqual(record.output, 'The reader works; I changed nothing.');
		assert.ok(!record.notices.some(n => n.startsWith('The answer says')), JSON.stringify(record.notices));
	});

	test('AI Agent card: a quoted false claim gets one correction round, never a second', async () => {
		const claim = 'I fixed the reader in entityDetailEditor.ts.';
		let a = 0;
		const { record, checks } = await runCard(r => isCheck(r)
			? { text: JSON.stringify({ done: false, missing: '', reason: 'no change', false_claim: claim }) }
			: (a++ === 0 ? { tools: [{ name: 'anyagent_read_file', args: { path: FILE, start_line: 1, end_line: 40 } }] } : { text: `${claim} All good.` }));
		assert.strictEqual(checks.length, 2, 'checked twice, sent back once');
		assert.ok(record.notices.includes(falseClaimSentence(claim)));
		assert.strictEqual(a, 3, 'one correction reply, no more');
	});

	test('AI Agent card: the same range read again is blocked; after every change of approach the tools are off and it answers, not as complete', async () => {
		let a = 0;
		const { record, reads, transport } = await runCard(r => isCheck(r) ? { text: JSON.stringify({ done: true, missing: '', reason: 'ok' }) } : (++a <= 60 && (r.body.tools as unknown[] | undefined)?.length ? { tools: [{ name: 'anyagent_read_file', args: { path: FILE, start_line: 1290, end_line: 1320 } }] } : { text: 'The reader works.' }));
		assert.strictEqual(reads.filter(x => x.startsWith('anyagent_read_file')).length, 1, reads.join('\n'));
		assert.match(String(record.output), /^The reader works\.\n\nNot finished:\n1\. item 1 \(The request\): /);
		assert.ok(record.notices.includes(NOTHING_LEFT_TO_TRY_NOTICE), JSON.stringify(record.notices));
		assert.strictEqual(record.stopReason, 'no_progress');
		assert.strictEqual(record.goalNotReached, true);
		// at most 1 read, 5 stalls of 6 repeats and the answer (here "not" checks change the approach earlier)
		assert.ok(transport.requests.filter(r => !isCheck(r)).length <= 32, `${transport.requests.length} requests`);
		assert.ok(record.trace.some(t => t.kind === 'blocked' && /^Not run again: you already read lines 1290-1320/.test(t.text ?? '')));
	});
	// ----- UI-187 follow-up: the card's own language and a stalled card run -----

	// allow-any-unicode-next-line
	const ZH_GOAL = '检查读取组件能不能用，并说明原因。';
	const ZH_RULE = 'Answer in Chinese (the language of the goal).';
	const isCardConclusion = (r: IRecordedRequest) => String(msgs(r)[0].content) === CARD_CONCLUSION_SYSTEM_PROMPT;
	const isRewrite = (r: IRecordedRequest) => String(msgs(r)[0].content).startsWith('You rewrite an answer into');

	test('card language: from the Goal and Rules with the same counting; a mixed text decides nothing', () => {
		assert.strictEqual(decidedAnswerLanguageOf(ZH_GOAL), 'Chinese');
		assert.strictEqual(decidedAnswerLanguageOf('Check whether the reader works and say why.'), 'English');
		// allow-any-unicode-next-line
		assert.strictEqual(decidedAnswerLanguageOf('Check the reader component in entityDetailEditor.ts and the run log, 读取'), undefined, 'mixed: no language');
		assert.strictEqual(decidedAnswerLanguageOf('1234'), undefined);
	});

	test('card run that gets no further: tools off with the language, the model still asks for tools: one conclusion call, what is not finished, progress saved', async () => {
		const { record, transport, reads } = await runCard(r => isCheck(r) ? { text: '{"done": true, "missing": "", "reason": "ok"}' }
			// allow-any-unicode-next-line
			: isCardConclusion(r) ? { text: '结论：读取组件能用。END-CONC' }
				: { tools: [{ name: 'anyagent_read_file', args: { path: FILE, start_line: 1290, end_line: 1320 } }] }, undefined, ZH_GOAL);
		assert.strictEqual(reads.filter(x => x.startsWith('anyagent_read_file')).length, 1);
		const all = transport.requests.flatMap(r => msgs(r).filter(m => m.role === 'user' || m.role === 'tool').map(m => String(m.content)));
		assert.ok(all.some(t => t.startsWith('Your tools are now turned off: every change of approach was used') && t.endsWith(ZH_RULE)), 'tools-off message names the language');
		assert.ok(all.some(t => t.startsWith('Not run again') && t.endsWith(ZH_RULE)), 'block text names the language');
		const conc = transport.requests.filter(isCardConclusion);
		assert.strictEqual(conc.length, 1);
		assert.strictEqual(conc[0].body.tools, undefined);
		assert.ok(String(msgs(conc[0]).at(-1)!.content).endsWith(`Write your final answer now. ${ZH_RULE}`));
		assert.strictEqual(record.stopReason, 'no_progress');
		assert.strictEqual(record.goalNotReached, true, 'CI-247: not presented as complete');
		assert.ok(String(record.output).includes('END-CONC') && String(record.output).includes('Not finished:'));
		assert.match(record.error ?? '', /^The agent changed its approach several times and could not finish everything\. .*press Continue/);
		assert.match(STALLED_NOTICE, /^Stopped: its last calls brought nothing new\. Its progress was saved: press Continue/);
		assert.ok(record.progress, 'Continue appears');
		assert.strictEqual(transport.requests.filter(isRewrite).length, 0, 'the conclusion is already in Chinese');
		assert.ok(record.usage.total > 0);
	});

	test('card answer in the wrong language: one rewrite into the goal\'s language; a mixed goal gets no rule and no rewrite', async () => {
		let a = 0;
		const zh = await runCard(r => isCheck(r) ? { text: '{"done": true, "missing": "", "reason": "ok"}' }
			// allow-any-unicode-next-line
			: isRewrite(r) ? { text: '读取组件可以使用，第 1290 行的代码没有问题。END-ZH' }
				: (a++ === 0 ? { tools: [{ name: 'anyagent_read_file', args: { path: FILE, start_line: 1, end_line: 40 } }] } : { text: 'The reader works; the code at line 1290 is fine and the run log shows two good runs. END-EN' }), undefined, ZH_GOAL);
		assert.strictEqual(zh.transport.requests.filter(isRewrite).length, 1);
		assert.ok(String(zh.record.output).includes('END-ZH') && !String(zh.record.output).includes('END-EN'));
		const check = zh.transport.requests.find(isCheck)!;
		assert.ok(String(msgs(check).at(-1)!.content).includes('=== ANSWER LANGUAGE ===\nChinese'));
		assert.ok(zh.record.trace.some(t => t.kind === 'notice' && /^Answer rewritten in Chinese, the language of the goal/.test(t.text ?? '')));
		let b = 0;
		// allow-any-unicode-next-line
		const mixed = await runCard(r => isCheck(r) ? { text: '{"done": true, "missing": "", "reason": "ok"}' } : (b++ === 0 ? { tools: [{ name: 'anyagent_read_file', args: { path: FILE, start_line: 1, end_line: 40 } }] } : { text: 'The reader works; the code at line 1290 is fine and the run log shows two good runs. END-EN' }), undefined, 'Check the reader in entityDetailEditor.ts and the run log, then report. 读取');
		assert.strictEqual(mixed.transport.requests.filter(isRewrite).length, 0);
		assert.ok(!mixed.transport.requests.some(r => msgs(r).some(m => /Answer in (Chinese|English) \(the language of the goal\)/.test(String(m.content)))));
	});
});
