/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IChatFullText } from '../../common/agentCentralFullText.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { progressRowCopyTexts, stepRowCopyText, webImagePlaceholders, webProgressWithFullTexts, webSafeText } from '../../common/agentCentralWebChat.js';

/*
 * UI-169 (ANYAG-0807): every step row of a desktop Agent Central answer has Copy. It copies the complete original text
 * of the step (a tool row: the whole tool call, its parameters and its whole result or error), the same as the website's
 * row Copy, never the shortened row words.
 */
suite('UI-169 Agent Central: Copy on each step row', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const HOME = '/Users/someone';
	const LONG_ERROR = `Traceback: ${'line of the remote error; '.repeat(260)} in ${HOME}/x END-UI169-ERROR`;
	const LONG_RESULT = `{"rows": "${'r'.repeat(6000)}", "end": "END-UI169-RESULT"}`;
	const quote = (s: string) => s.split('\n').join('\n> ');
	const read = { id: 'c1', name: 'anyagent_get_ticket_data', args: { ticket_id: 'U169-0001' } };
	const log = { id: 'c2', name: 'anyagent_read_run_log', args: { ticket_id: 'U169-0001' } };
	const list = { id: 'c3', name: 'anyagent_list_workspaces', args: {} };

	function block(tool: string, params: string, result?: string, end?: string): string {
		let s = `\n\n> **AI Invoking Tool:** \`${tool}\`\n>\n> **Parameters:**\n> \`\`\`json\n> ${quote(params)}\n> \`\`\`\n`;
		if (result !== undefined) {
			s += `>\n> **Result:**\n> \`\`\`json\n> ${quote(result)}\n> \`\`\`\n> ${end}\n\n`;
		}
		return s;
	}

	/** A finished answer: a model row, a tool row with a long result, a blocked row, a failed row with a long error. */
	function finished() {
		const fullTexts: IChatFullText[] = [];
		const p = new AgentCentralProgress(40, () => 1000);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle({ kind: 'usage', step: 1, usage: { input: 10, output: 5 }, total: { input: 10, output: 5 } });
		p.handle({ kind: 'tool_call', step: 1, call: read });
		p.handle({ kind: 'tool_result', step: 1, call: read, outcome: { text: LONG_RESULT }, durationMs: 100 });
		p.handle({ kind: 'tool_call', step: 1, call: read });
		p.handle({ kind: 'tool_result', step: 1, call: read, outcome: { text: 'same', blocked: 'same read' }, durationMs: 0 });
		p.handle({ kind: 'tool_call', step: 1, call: log });
		p.handle({ kind: 'tool_result', step: 1, call: log, outcome: { text: LONG_ERROR, isError: true }, durationMs: 300 });
		p.handle({ kind: 'step_start', step: 2 });
		p.handle({ kind: 'text_delta', step: 2, text: 'x' });
		p.finish('done');
		const resultShown = `${LONG_RESULT.slice(0, 2500)}\n... (${LONG_RESULT.length - 2500} more characters not shown here; Copy copies all of it)`;
		fullTexts.push({ shown: resultShown, full: LONG_RESULT });
		const errorShown = `${LONG_ERROR.slice(0, 2500)}\n... (${LONG_ERROR.length - 2500} more characters not shown here; Copy copies all of it)`;
		fullTexts.push({ shown: errorShown, full: LONG_ERROR });
		const content = 'Let me look.'
			+ block('anyagent_get_ticket_data', JSON.stringify(read.args, null, 2), resultShown, '**Tool Completed Successfully**')
			+ block('anyagent_read_run_log', JSON.stringify(log.args, null, 2), errorShown, '**Tool Failed:** The run log could not be read.')
			+ 'The run failed.';
		return { p, content, fullTexts };
	}

	test('a finished answer: each row kind copies its complete text', () => {
		const { p, content, fullTexts } = finished();
		const rows = p.toWeb().rows;
		const texts = progressRowCopyTexts(p.toWeb(), content, fullTexts);
		assert.strictEqual(texts.length, rows.length);
		assert.deepStrictEqual(rows.map(r => [r.kind, r.state]), [['model', 'ok'], ['tool', 'ok'], ['tool', 'blocked'], ['tool', 'failed'], ['model', 'stopped']]);
		// model rows: their words
		assert.strictEqual(texts[0], 'Model picked 3 tools');
		assert.strictEqual(texts[4], 'Model call stopped');
		// a finished tool row: the whole call with its whole result (not the shortened one, not the row words)
		assert.ok(texts[1].startsWith('**AI Invoking Tool:** `anyagent_get_ticket_data`') && texts[1].includes('"ticket_id": "U169-0001"'), texts[1].slice(0, 200));
		assert.ok(texts[1].includes('END-UI169-RESULT') && texts[1].includes(LONG_RESULT) && !texts[1].includes('not shown here'));
		assert.ok(texts[1].endsWith('**Tool Completed Successfully**'));
		// a blocked row (not run again): its words with the tool id
		assert.strictEqual(texts[2], 'Reading a ticket (not run again: same read as before) (anyagent_get_ticket_data)');
		// a failed row: the whole error, home folder kept (it stays on this computer)
		assert.ok(texts[3].includes(LONG_ERROR) && texts[3].includes(`${HOME}/x END-UI169-ERROR`) && texts[3].endsWith('**Tool Failed:** The run log could not be read.'));
		assert.ok(texts[3].length > rows[3].label.length + 5000);
	});

	test('reopened from History (saved record): the same texts as the website row Copy, minus the website masking', () => {
		const { p, content, fullTexts } = finished();
		const saved = AgentCentralProgress.fromRecord(JSON.parse(JSON.stringify(p.toRecord())))!;
		const texts = progressRowCopyTexts(saved.toWeb(), content, fullTexts);
		assert.deepStrictEqual(texts, progressRowCopyTexts(p.toWeb(), content, fullTexts));
		const web = webProgressWithFullTexts(saved.toWeb(), content, fullTexts, t => webSafeText(webImagePlaceholders(t), HOME));
		const webTexts = web.rows.map(stepRowCopyText);
		assert.deepStrictEqual(webTexts.map((t, i) => t === texts[i]), [true, true, true, false, true]);
		assert.strictEqual(webTexts[3], texts[3].split(HOME).join('~'));
	});

	test('a running answer: the running tool row copies the call and its parameters so far', () => {
		const p = new AgentCentralProgress(40, () => 1000);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle({ kind: 'usage', step: 1, usage: { input: 1, output: 1 }, total: { input: 1, output: 1 } });
		p.handle({ kind: 'tool_call', step: 1, call: list });
		const content = 'Checking.' + block('anyagent_list_workspaces', '{}');
		const texts = progressRowCopyTexts(p.toWeb(), content, []);
		assert.deepStrictEqual(p.toWeb().rows.map(r => r.state), ['ok', 'running']);
		assert.strictEqual(texts[1], '**AI Invoking Tool:** `anyagent_list_workspaces`\n\n**Parameters:**\n```json\n{}\n```');
		// the block not written yet: the row words with the tool id
		assert.deepStrictEqual(progressRowCopyTexts(p.toWeb(), 'Checking.', undefined), ['Model picked 1 tool', 'Listing the workspaces (anyagent_list_workspaces)']);
		// a model row still waiting
		p.handle({ kind: 'tool_result', step: 1, call: list, outcome: { text: '[]' }, durationMs: 5 });
		p.handle({ kind: 'step_start', step: 2 });
		assert.strictEqual(progressRowCopyTexts(p.toWeb(), content, [])[2], 'Waiting for the model');
	});

	test('stepRowCopyText: complete text first, else the words with the tool id', () => {
		assert.strictEqual(stepRowCopyText({ label: 'Reading a ticket', tool: 'anyagent_get_ticket_data', full_text: 'FULL' }), 'FULL');
		assert.strictEqual(stepRowCopyText({ label: 'Reading a ticket', tool: 'anyagent_get_ticket_data' }), 'Reading a ticket (anyagent_get_ticket_data)');
		assert.strictEqual(stepRowCopyText({ label: 'my_tool', tool: 'my_tool' }), 'my_tool');
		assert.strictEqual(stepRowCopyText({ label: 'Model answered' }), 'Model answered');
	});
});
