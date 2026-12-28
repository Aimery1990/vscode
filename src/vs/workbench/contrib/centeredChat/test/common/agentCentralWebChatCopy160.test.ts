/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { encodeAnyAgentWebResponse } from '../../../../../platform/anyagentWeb/common/anyagentWeb.js';
import { maskSecretsInTextForWeb } from '../../../workspacesExplorer/common/aiSecretMask.js';
import { PROTECTED_NOT_RECORDED } from '../../../aiAgent/common/protectedRecord.js';
import { cutHeadForChat, IChatFullText, shownText } from '../../common/agentCentralFullText.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { IWebChatMessage, PROTECTED_CALL_LINE, webWithoutProtected, WEB_CHAT_FULL_TEXT_MAX, webChatCopyText, webChatText, webChatWindow, progressRowCopyTexts, webFitMessages, webFullText, webImagePlaceholders, webProgressWithFullTexts, webSafeText, webToolBlockTexts } from '../../common/agentCentralWebChat.js';

/*
 * UI-160 (ANYAG-0789): AnyAgent Web shows the step rows and the messages shortened, but its Copy buttons copy the
 * complete original, like the computer's Copy: chat.poll / chat.open send each tool row's whole tool block (full_text)
 * and a message's whole text (copy_text) when the shown text is less.
 */
suite('UI-160 AnyAgent Web chat: Copy copies the complete original', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const HOME = '/Users/someone';
	const KEY = 'sk-proj-UI160FAKEFAKEFAKEFAKE0001';
	const LONG_ERROR = `Traceback: ${'line of the remote error; '.repeat(260)} key ${KEY} in ${HOME}/x END-UI160-ERROR`;
	const safe = (t: string) => webSafeText(webImagePlaceholders(t), HOME);
	const quote = (s: string) => s.split('\n').join('\n> ');

	/** The answer and its step rows as Agent Central makes them (the block format of _runChatToolCall). */
	function answer() {
		const fullTexts: IChatFullText[] = [];
		const p = new AgentCentralProgress(40, () => 1000);
		const read = { id: 'c1', name: 'anyagent_get_ticket_data', args: { ticket_id: 'U160-0001' } };
		const log = { id: 'c2', name: 'anyagent_read_run_log', args: { ticket_id: 'U160-0001' } };
		p.handle({ kind: 'step_start', step: 1 });
		p.handle({ kind: 'usage', step: 1, usage: { input: 10, output: 5 }, total: { input: 10, output: 5 } });
		p.handle({ kind: 'tool_call', step: 1, call: read });
		p.handle({ kind: 'tool_result', step: 1, call: read, outcome: { text: '{}' }, durationMs: 100 });
		p.handle({ kind: 'tool_call', step: 1, call: read });
		p.handle({ kind: 'tool_result', step: 1, call: read, outcome: { text: 'same', blocked: 'same read' }, durationMs: 0 });
		p.handle({ kind: 'tool_call', step: 1, call: log });
		p.handle({ kind: 'tool_result', step: 1, call: log, outcome: { text: LONG_ERROR, isError: true }, durationMs: 300 });
		p.handle({ kind: 'step_start', step: 2 });
		p.handle({ kind: 'text_delta', step: 2, text: 'x' });
		p.finish('done');
		const params = shownText(JSON.stringify(read.args, null, 2), t => cutHeadForChat(t, 2500), fullTexts);
		const resultFull = LONG_ERROR;
		const resultShown = `${LONG_ERROR.slice(0, 2500)}\n... (${LONG_ERROR.length - 2500} more characters not shown here; Copy copies all of it)`;
		fullTexts.push({ shown: resultShown, full: resultFull });
		const content = `Let me look.\n\n> **AI Invoking Tool:** \`anyagent_get_ticket_data\`\n>\n> **Parameters:**\n> \`\`\`json\n> ${quote(params)}\n> \`\`\`\n>\n> **Result:**\n> \`\`\`json\n> {"title": "Weekly review"}\n> \`\`\`\n> **Tool Completed Successfully**\n\n`
			+ `> **AI Invoking Tool:** \`anyagent_read_run_log\`\n>\n> **Parameters:**\n> \`\`\`json\n> {}\n> \`\`\`\n>\n> **Result:**\n> \`\`\`json\n> ${quote(resultShown)}\n> \`\`\`\n> **Tool Failed:** The run log could not be read.\n\nThe run failed.`;
		return { content, fullTexts, progress: JSON.parse(JSON.stringify(p.toRecord())) };
	}

	test('the tool blocks of an answer, in order, without the quote marks', () => {
		const { content } = answer();
		const blocks = webToolBlockTexts(content);
		assert.deepStrictEqual(blocks.map(b => b.tool), ['anyagent_get_ticket_data', 'anyagent_read_run_log']);
		assert.ok(blocks[0].text.startsWith('**AI Invoking Tool:** `anyagent_get_ticket_data`\n\n**Parameters:**\n```json\n{'), blocks[0].text);
		assert.ok(blocks[0].text.endsWith('**Tool Completed Successfully**'));
		assert.ok(!blocks[1].text.split('\n').some(l => l.startsWith('>')));
		assert.deepStrictEqual(webToolBlockTexts('no tools here'), []);
	});

	test('each tool row gets its whole tool block as full_text (masked); a blocked row and model rows get none', () => {
		const { content, fullTexts, progress } = answer();
		const web = AgentCentralProgress.fromRecord(progress)!.toWeb();
		const out = webProgressWithFullTexts(web, content, fullTexts, safe);
		const tools = out.rows.filter(r => r.kind === 'tool');
		assert.deepStrictEqual(tools.map(r => [r.tool, r.state, !!r.full_text]), [['anyagent_get_ticket_data', 'ok', true], ['anyagent_get_ticket_data', 'blocked', false], ['anyagent_read_run_log', 'failed', true]]);
		assert.ok(out.rows.filter(r => r.kind === 'model').every(r => r.full_text === undefined));
		const err = tools[2].full_text!;
		assert.ok(err.length > 5000 && err.includes('END-UI160-ERROR') && err.includes('**Tool Failed:** The run log could not be read.'), String(err.length));
		assert.ok(!err.includes('not shown here') && !err.includes(KEY) && !err.includes(HOME) && err.includes('~/x'));
		assert.ok(tools[0].full_text!.includes('"ticket_id": "U160-0001"'));
		// the labels stay short; the rest of the progress is the same
		assert.deepStrictEqual(out.rows.map(r => r.label), web.rows.map(r => r.label));
		assert.strictEqual(out.summary, web.summary);
		// an answer without tool rows gets no texts
		const plain = { ...web, rows: web.rows.filter(r => r.kind === 'model') };
		assert.deepStrictEqual(webProgressWithFullTexts(plain, content, fullTexts, safe), plain);
	});

	test('a row whose block is missing keeps no full_text (rows and blocks matched by tool id, in order)', () => {
		const { fullTexts, progress } = answer();
		const web = AgentCentralProgress.fromRecord(progress)!.toWeb();
		const onlyLog = '> **AI Invoking Tool:** `anyagent_read_run_log`\n>\n> **Tool Error:** boom';
		const out = webProgressWithFullTexts(web, onlyLog, fullTexts, safe);
		const tools = out.rows.filter(r => r.kind === 'tool');
		assert.deepStrictEqual(tools.map(r => r.full_text), [undefined, undefined, '**AI Invoking Tool:** `anyagent_read_run_log`\n\n**Tool Error:** boom']);
	});

	test('copy_text: the answer with its tool blocks whole (like the computer\'s Copy); only when the shown text is less', () => {
		const { content, fullTexts } = answer();
		const shown = webChatText('assistant', content, HOME);
		assert.ok(shown.includes('[Tools used: anyagent_get_ticket_data, anyagent_read_run_log (failed)]'));
		const copy = webChatCopyText('assistant', content, fullTexts, shown, HOME)!;
		assert.ok(copy.startsWith('Let me look.') && copy.endsWith('The run failed.') && copy.includes('END-UI160-ERROR') && !copy.includes('not shown here'));
		assert.ok(!copy.includes(KEY) && !copy.includes(HOME));
		assert.strictEqual(webChatCopyText('assistant', 'Short answer.', undefined, webChatText('assistant', 'Short answer.', HOME), HOME), undefined);
		const long = `START${'y'.repeat(20000)}END`;
		const longShown = webChatText('user', long, HOME);
		assert.ok(longShown.length < long.length && longShown.includes('Copy copies all of it'));
		assert.strictEqual(webChatCopyText('user', long, undefined, longShown, HOME), long);
		assert.strictEqual(webChatCopyText('user', 'hi', undefined, webChatText('user', 'hi', HOME), HOME), undefined);
	});

	test('AI-07: a call that touched a protected location, or that still runs: the website gets which tool it was, this computer keeps all of it', () => {
		const call = (args: string, rest: string) => `> **AI Invoking Tool:** \`anyagent_read_file\`\n>\n> **Parameters:**\n> \`\`\`json\n> ${quote(args)}\n> \`\`\`\n${rest}`;
		const result = (text: string, end = '> **Tool Completed Successfully**') => `>\n> **Result:**\n> \`\`\`json\n> ${quote(text)}\n> \`\`\`\n${end}\n\n`;
		const mark = `>\n> ${PROTECTED_CALL_LINE}\n`;
		const fullTexts: IChatFullText[] = [{ shown: 'PASS=hun... (cut)', full: 'PASS=hunter22\n\nand all of it' }];
		const asked = `>\n> **Permission:** Read /x/secret.txt (needs the folder /x): Allowed once by you. Answered on AnyAgent Web.\n`;
		const content = `I look.\n\n${call('{"path": "/x/secret.txt"}', asked + mark + result('PASS=hun... (cut)'))}${call('{"path": "/x/a.txt"}', result('plain\n**AI Invoking Tool:** `anyagent_read_file`\nhunter22 is no secret here'))}`
			+ `${call('{"path": "/x/secret2.txt"}', mark + result('**AI Invoking Tool:** `anyagent_read_file`\n**Result:**\nhunter33', '> **Tool Failed:** /x/secret2.txt is locked'))}The answer.\n\n${call('{"path": "/x/hunter44"}', '')}`;
		const web = webWithoutProtected(content);
		assert.deepStrictEqual([web.includes('secret.txt'), web.includes('PASS'), web.includes('secret2'), web.includes('hunter33'), web.includes('hunter44'), web.includes('hunter22 is no secret here')], [false, false, false, false, false, true], web);
		assert.ok(web.includes('> **Permission:** Allowed once by you. Answered on AnyAgent Web.\n'), web);
		assert.deepStrictEqual([web.split(PROTECTED_NOT_RECORDED).length - 1, web.startsWith('I look.'), web.includes('\nThe answer.\n')], [2, true, true]);
		assert.strictEqual(webWithoutProtected(answer().content), answer().content, 'other calls are sent as they were');
		const copy = webChatCopyText('assistant', content, fullTexts, webChatText('assistant', content, HOME), HOME)!;
		assert.deepStrictEqual(['hunter33', 'hunter44', 'all of it', 'PASS'].filter(t => copy.includes(t)), []);
		const p = new AgentCentralProgress(40, () => 1000);
		const read = { id: 'c1', name: 'anyagent_read_file', args: { path: '/x/secret.txt' } };
		p.handle({ kind: 'step_start', step: 1 });
		// (the head of a block inside a result counts as one more, so the fourth row is the third call)
		for (let i = 0; i < 4; i++) {
			p.handle({ kind: 'tool_call', step: 1, call: read });
			p.handle({ kind: 'tool_result', step: 1, call: read, outcome: { text: '{}' }, durationMs: 100 });
		}
		p.addJobRow(`Checked ${HOME}/x`, `The key is ${KEY}`, 0, 'ok');
		const rows = webProgressWithFullTexts(p.toWeb(), content, fullTexts, safe).rows;
		assert.ok(!/hunter33|hunter44|all of it|PASS|someone|FAKEFAKE/.test(JSON.stringify(rows)), JSON.stringify(rows));
		assert.strictEqual(rows.filter(r => r.full_text?.includes(PROTECTED_NOT_RECORDED)).length, 2);
		// what the computer's own Copy gives is whole
		assert.ok(progressRowCopyTexts(p.toWeb(), content, fullTexts)[1].includes('and all of it'));
	});

	test('a complete text is cut only past the limit, with a note', () => {
		assert.strictEqual(webFullText('abc'), 'abc');
		const big = webFullText('z'.repeat(WEB_CHAT_FULL_TEXT_MAX + 10));
		assert.ok(big.startsWith('z'.repeat(WEB_CHAT_FULL_TEXT_MAX)) && big.endsWith('[Cut here: 10 more characters are on the computer.]'));
	});

	test('chat.open counts the complete texts too (the relay takes at most 5 MB)', () => {
		const row = { time: '09:00:00', kind: 'tool' as const, label: 'Reading the run log', tool: 'anyagent_read_run_log', state: 'failed' as const, duration: '0.3 s', full_text: 'f'.repeat(1000) };
		const progress = { done: true, step: 1, step_limit: 40, activity: '', meta: '', elapsed_s: 1, tokens: 1, tokens_text: '1 token', rows: [row], summary: 's' };
		const msgs: IWebChatMessage[] = Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, role: 'assistant', text: 'short', copy_text: 'c'.repeat(1000), done: true, progress }));
		const w = webChatWindow(msgs, undefined, 30, 120_000, 4500);
		assert.deepStrictEqual([w.messages.length, w.earlier_count], [2, 8]);
		assert.deepStrictEqual(webChatWindow(msgs, undefined, 30, 120_000, 10).messages.length, 1);
		assert.strictEqual(webChatWindow(msgs, undefined).messages.length, 10);
		assert.ok(maskSecretsInTextForWeb(KEY) !== KEY);
	});

	test('AI-07: the answer of a long job stays below the 5 MB of the relay: its complete texts are cut, and say how much is missing', () => {
		const row = (n: number) => ({ time: '09:00:00', kind: 'tool' as const, label: `Reading ${n}.md`, tool: 'anyagent_read_file', state: 'ok' as const, duration: '0.3 s', full_text: '中'.repeat(40_000) });
		const progress = { done: false, step: 60, step_limit: 0, activity: '', meta: '', elapsed_s: 1, tokens: 1, tokens_text: '1 token', rows: Array.from({ length: 60 }, (_, i) => row(i)), summary: '' };
		const live: IWebChatMessage = { id: 'r1', role: 'assistant', text: 'Working on it.', done: false, progress };
		const short: IWebChatMessage = { id: 'm0', role: 'user', text: 'Do it', done: true };
		const encoded = encodeAnyAgentWebResponse('1', { ok: true, result: { messages: webFitMessages([short, live]) } });
		const got = JSON.parse(encoded);
		assert.deepStrictEqual(
			{ ok: got.ok, texts: got.result?.messages.map((m: IWebChatMessage) => m.text), rows: got.result?.messages[1].progress.rows.length, note: /\[Cut here.*/.exec(got.result?.messages[1].progress.rows[59].full_text)?.[0] },
			{ ok: true, texts: ['Do it', 'Working on it.'], rows: 60, note: '[Cut here: 27500 more characters are on the computer.]' });
		assert.deepStrictEqual(webFitMessages([short]), [short]);
		// (a text that was cut before says what is missing in all)
		assert.ok(webFitMessages([{ ...short, copy_text: webFullText('z'.repeat(WEB_CHAT_FULL_TEXT_MAX + 10)) }], 300_000)[0].copy_text!.endsWith('[Cut here: 200010 more characters are on the computer.]'));
	});
});
