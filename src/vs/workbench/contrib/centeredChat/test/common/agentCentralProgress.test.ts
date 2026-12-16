/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentLoopEvent } from '../../../aiAgent/common/agentLoop.js';
import { AGENT_CENTRAL_TOOL_IDS } from '../../common/agentCentralTools.js';
import { AGENT_CENTRAL_TOOL_PLAIN_NAMES, AGENT_PROGRESS_MAX_SAVED_ROWS, AgentCentralProgress, formatDuration, formatTokens, plainToolName, progressSummary } from '../../common/agentCentralProgress.js';

suite('Agent Central live steps (UI-154)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function clock(start = Date.parse('2026-12-15T14:00:00')) {
		const c = { t: start, now: () => c.t, add: (ms: number) => { c.t += ms; } };
		return c;
	}
	const call = (name: string, id = `c_${name}`) => ({ id, name, args: {} });
	const usage = (step: number, input: number, output: number, totalIn: number, totalOut: number): AgentLoopEvent => ({ kind: 'usage', step, usage: { input, output }, total: { input: totalIn, output: totalOut } });

	test('plain tool names: every Agent Central tool has one; unknown tools keep their id', () => {
		for (const id of AGENT_CENTRAL_TOOL_IDS) {
			assert.ok(AGENT_CENTRAL_TOOL_PLAIN_NAMES[id], `no plain name for ${id}`);
			assert.ok(!/anyagent_|_/.test(plainToolName(id)), `${id} -> ${plainToolName(id)}`);
		}
		assert.strictEqual(plainToolName('anyagent_get_workflow'), 'Reading the workflow');
		assert.strictEqual(plainToolName('anyagent_edit_workflow'), 'Changing the workflow');
		assert.strictEqual(plainToolName('anyagent_create_ticket'), 'Creating a ticket');
		assert.strictEqual(plainToolName('some_new_tool'), 'some_new_tool');
		assert.strictEqual(plainToolName('toString'), 'toString');
	});

	test('formatting: seconds, tokens, summary', () => {
		assert.strictEqual(formatDuration(46_400), '46 s');
		assert.strictEqual(formatDuration(125_000), '2 min 5 s');
		assert.strictEqual(formatDuration(420, true), '0.4 s');
		assert.strictEqual(formatTokens(850), '850 tokens');
		assert.strictEqual(formatTokens(4120), '4.1k tokens');
		assert.strictEqual(formatTokens(31_400), '31k tokens');
		assert.strictEqual(formatTokens(2000, true), 'about 2k tokens');
		assert.strictEqual(progressSummary(8, 12, 46_000, 31_000), '8 steps · 12 tool calls · 46 s · 31k tokens');
		assert.strictEqual(progressSummary(1, 1, 3_000, 900), '1 step · 1 tool call · 3 s · 900 tokens');
		assert.strictEqual(progressSummary(2, 0, 3_000, 900, false, 'cancelled'), '2 steps · 0 tool calls · 3 s · 900 tokens · stopped');
		assert.strictEqual(progressSummary(40, 39, 3_000, 900, false, 'max_steps'), '40 steps · 39 tool calls · 3 s · 900 tokens · step limit reached');
	});

	test('events -> status line, rows, summary', () => {
		const c = clock();
		const p = new AgentCentralProgress(40, c.now);
		assert.strictEqual(p.activityText(), 'Waiting for the model…');
		assert.strictEqual(p.metaText(), 'Step 1 / 40 · 0 s · 0 tokens');

		p.handle({ kind: 'step_start', step: 1 });
		c.add(1500);
		assert.strictEqual(p.rowLabel(p.rows[0]), 'Waiting for the model');
		p.handle({ kind: 'thinking', step: 1, text: 'I should read ' });
		p.handle({ kind: 'thinking', step: 1, text: 'the workflow first.' });
		assert.strictEqual(p.activityText(), 'Thinking…');
		assert.strictEqual(p.rowLabel(p.rows[0]), 'Thinking');
		assert.strictEqual(p.thinking.get(1), 'I should read the workflow first.');
		p.handle(usage(1, 1000, 200, 1000, 200));
		p.handle({ kind: 'tool_call', step: 1, call: call('anyagent_get_workflow') });
		assert.strictEqual(p.activityText(), 'Running: Reading the workflow…');
		c.add(3000);
		assert.strictEqual(p.metaText(), 'Step 1 / 40 · 4 s · 1.2k tokens');
		p.handle({ kind: 'tool_result', step: 1, call: call('anyagent_get_workflow'), outcome: { text: '{}' }, durationMs: 3000 });
		assert.strictEqual(p.activityText(), 'Waiting for the model…');

		p.handle({ kind: 'step_start', step: 2 });
		c.add(1000);
		p.handle(usage(2, 1500, 100, 2500, 300));
		p.handle({ kind: 'tool_call', step: 2, call: call('anyagent_edit_workflow', 'a') });
		p.handle({ kind: 'tool_result', step: 2, call: call('anyagent_edit_workflow', 'a'), outcome: { text: 'Error: locked', isError: true }, durationMs: 200 });
		p.handle({ kind: 'tool_call', step: 2, call: call('anyagent_get_workflow', 'b') });
		p.handle({ kind: 'tool_result', step: 2, call: call('anyagent_get_workflow', 'b'), outcome: { text: 'Not run again', blocked: 'Not run again' }, durationMs: 0 });

		p.handle({ kind: 'step_start', step: 3 });
		assert.strictEqual(p.metaText(), 'Step 3 / 40 · 5 s · 2.8k tokens');
		p.handle({ kind: 'text_delta', step: 3, text: 'Done.' });
		assert.strictEqual(p.activityText(), 'Writing the answer…');
		c.add(1000);
		p.handle(usage(3, 2000, 50, 4500, 350));
		p.finish('done');

		assert.strictEqual(p.activityText(), '');
		assert.deepStrictEqual(p.rows.map(r => [r.kind, p.rowLabel(r), r.state]), [
			['model', 'Model picked 1 tool', 'ok'],
			['tool', 'Reading the workflow', 'ok'],
			['model', 'Model picked 2 tools', 'ok'],
			['tool', 'Changing the workflow', 'failed'],
			['tool', 'Reading the workflow (not run again: same read as before)', 'blocked'],
			['model', 'Model answered', 'ok'],
		]);
		assert.deepStrictEqual(p.rows.map(r => r.ms), [1500, 3000, 1000, 200, 0, 1000]);
		assert.strictEqual(p.rows[0].tokens, 1200);
		assert.strictEqual(p.summary(), '3 steps · 3 tool calls · 6 s · 4.9k tokens');
		// events after the end change nothing
		p.handle({ kind: 'step_start', step: 4 });
		assert.strictEqual(p.steps, 3);
	});

	test('the step limit shown follows the current limit (it grows while building)', () => {
		const p = new AgentCentralProgress(40, () => 0);
		p.handle({ kind: 'step_start', step: 1 });
		p.stepLimit = 60;
		assert.ok(p.metaText().startsWith('Step 1 / 60'));
	});

	test('stopped while a tool runs: the running rows are marked stopped, the summary says stopped', () => {
		const c = clock();
		const p = new AgentCentralProgress(40, c.now);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle(usage(1, 10, 10, 10, 10));
		p.handle({ kind: 'tool_call', step: 1, call: call('anyagent_run_ticket') });
		c.add(2000);
		p.finish('cancelled');
		assert.strictEqual(p.rows[1].state, 'stopped');
		assert.strictEqual(p.rows[1].ms, 2000);
		assert.strictEqual(p.summary(), '1 step · 0 tool calls · 2 s · 20 tokens · stopped');
	});

	test('no thinking from the model: nothing is kept', () => {
		const p = new AgentCentralProgress(40, () => 0);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle({ kind: 'thinking', step: 1, text: '' });
		p.handle({ kind: 'text_delta', step: 1, text: 'Hi' });
		assert.strictEqual(p.thinking.size, 0);
		assert.strictEqual(p.rows[0].thought, undefined);
	});

	test('saved record: small, read back as a finished progress with the same summary and rows', () => {
		const c = clock();
		const p = new AgentCentralProgress(40, c.now);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle({ kind: 'thinking', step: 1, text: 'long thinking text '.repeat(50) });
		c.add(800);
		p.handle(usage(1, 100, 20, 100, 20));
		p.handle({ kind: 'tool_call', step: 1, call: call('anyagent_create_ticket') });
		c.add(400);
		p.handle({ kind: 'tool_result', step: 1, call: call('anyagent_create_ticket'), outcome: { text: '{}' }, durationMs: 400 });
		p.handle({ kind: 'step_start', step: 2 });
		c.add(300);
		p.handle(usage(2, 200, 30, 300, 50));
		p.finish();
		const record = p.toRecord();
		const json = JSON.stringify(record);
		assert.ok(!json.includes('long thinking text'), 'thinking text is not saved');
		assert.ok(json.length < 260, `${json.length}: ${json}`);
		assert.deepStrictEqual(record.rows, [
			[0, 'm', 'Model picked 1 tool', 'ok', 800],
			[800, 't', 'Creating a ticket', 'ok', 400, 'anyagent_create_ticket'],
			[1200, 'm', 'Model replied with nothing', 'ok', 300],
		]);
		const back = AgentCentralProgress.fromRecord(JSON.parse(json))!;
		assert.ok(back.done);
		assert.strictEqual(back.summary(), p.summary());
		assert.strictEqual(back.summary(), '2 steps · 1 tool call · 1 s · 350 tokens');
		assert.deepStrictEqual(back.rows.map(r => back.rowLabel(r)), ['Model picked 1 tool', 'Creating a ticket', 'Model replied with nothing']);
		assert.strictEqual(AgentCentralProgress.fromRecord(undefined), undefined);
		assert.strictEqual(AgentCentralProgress.fromRecord({ rows: 'x' }), undefined);
	});

	test('saved rows are capped; the summary keeps the real counts', () => {
		const p = new AgentCentralProgress(200, () => 0);
		for (let s = 1; s <= 100; s++) {
			p.handle({ kind: 'step_start', step: s });
			p.handle(usage(s, 1, 1, s, s));
			p.handle({ kind: 'tool_call', step: s, call: call('anyagent_get_workflow') });
			p.handle({ kind: 'tool_result', step: s, call: call('anyagent_get_workflow'), outcome: { text: '' }, durationMs: 1 });
		}
		p.finish();
		const r = p.toRecord();
		assert.strictEqual(r.rows!.length, AGENT_PROGRESS_MAX_SAVED_ROWS);
		assert.strictEqual(AgentCentralProgress.fromRecord(r)!.summary(), '100 steps · 100 tool calls · 0 s · 200 tokens');
	});

	test('web state: status line while it runs, summary and rows when done', () => {
		const c = clock(Date.parse('2026-12-15T14:00:00'));
		const p = new AgentCentralProgress(40, c.now);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle(usage(1, 500, 100, 500, 100));
		p.handle({ kind: 'tool_call', step: 1, call: call('anyagent_get_ticket_data') });
		c.add(2500);
		const live = p.toWeb();
		assert.strictEqual(live.done, false);
		assert.strictEqual(live.activity, 'Running: Reading a ticket…');
		assert.strictEqual(live.meta, 'Step 1 / 40 · 2 s · 600 tokens');
		assert.strictEqual(live.elapsed_s, 2.5);
		assert.strictEqual(live.summary, '');
		assert.deepStrictEqual(live.rows.map(r => [r.time, r.label, r.state, r.duration]), [['14:00:00', 'Model picked 1 tool', 'ok', '0.0 s'], ['14:00:00', 'Reading a ticket', 'running', '']]);
		p.handle({ kind: 'tool_result', step: 1, call: call('anyagent_get_ticket_data'), outcome: { text: '' }, durationMs: 2500 });
		p.finish();
		const done = p.toWeb();
		assert.strictEqual(done.done, true);
		assert.strictEqual(done.activity, '');
		assert.strictEqual(done.summary, '1 step · 1 tool call · 2 s · 600 tokens');
		assert.strictEqual(done.rows[1].duration, '2.5 s');
	});
});
