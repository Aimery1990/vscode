/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';

/*
 * UI-199 (ANYAG-0954): the finished live progress and the saved one are the same: every row's state, words and note
 * (kept apart from the words), and the summary; AnyAgent Web gets the same rows from both.
 */
suite('UI-199 live steps equal saved steps', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const call = (name: string, id = `c_${name}`) => ({ id, name, args: {} });

	function run(): AgentCentralProgress {
		let t = Date.parse('2026-12-22T01:00:00');
		const p = new AgentCentralProgress(40, () => t);
		p.handle({ kind: 'step_start', step: 1 });
		t += 300;
		p.handle({ kind: 'usage', step: 1, usage: { input: 100, output: 10 }, total: { input: 100, output: 10 } });
		p.handle({ kind: 'tool_call', step: 1, call: call('anyagent_memory_write') });
		t += 200;
		// the last tool's note ("Saved to ...") arrives with its result
		p.handle({ kind: 'tool_result', step: 1, call: call('anyagent_memory_write'), outcome: { text: '{}', note: 'Saved to This chat: n1.md' }, durationMs: 200 });
		p.handle({ kind: 'step_start', step: 2 });
		t += 100;
		p.handle({ kind: 'usage', step: 2, usage: { input: 50, output: 5 }, total: { input: 150, output: 15 } });
		p.finish();
		return p;
	}

	test('the note is saved apart from the words and read back; rows and summary are equal', () => {
		const live = run();
		const record = live.toRecord();
		assert.deepStrictEqual(record.rows![1], [300, 't', 'Saving a memory', 'ok', 200, 'anyagent_memory_write', '', 'Saved to This chat: n1.md']);
		const saved = AgentCentralProgress.fromRecord(JSON.parse(JSON.stringify(record)))!;
		const view = (p: AgentCentralProgress) => p.rows.map(r => [p.rowLabel(r), r.state, r.note ?? '', Math.round(r.ms ?? 0)]);
		assert.deepStrictEqual(view(saved), view(live));
		assert.strictEqual(saved.summary(), live.summary());
		assert.ok(live.rows.every(r => r.state !== 'running'));
	});

	test('AnyAgent Web rows are the same live and saved (the note follows the words); older records keep their words', () => {
		const live = run();
		const saved = AgentCentralProgress.fromRecord(live.toRecord())!;
		assert.deepStrictEqual(saved.toWeb().rows, live.toWeb().rows);
		assert.strictEqual(live.toWeb().rows[1].label, 'Saving a memory · Saved to This chat: n1.md');
		// a record saved before UI-199: the note is part of the words
		const old = AgentCentralProgress.fromRecord({ s: 0, d: 500, n: 2, t: 1, k: 165, rows: [[300, 't', 'Saving a memory · Saved to This chat: n1.md', 'ok', 200, 'anyagent_memory_write']] })!;
		assert.strictEqual(old.rowLabel(old.rows[0]), 'Saving a memory · Saved to This chat: n1.md');
		assert.strictEqual(old.rows[0].note, undefined);
	});

	test('a row without a note or tool keeps the short record', () => {
		const live = run();
		assert.deepStrictEqual(live.toRecord().rows![0], [0, 'm', 'Model picked 1 tool', 'ok', 300]);
	});
});
