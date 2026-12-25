/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentLoopEvent } from '../../../aiAgent/common/agentLoop.js';
import { IIntentTimeline, IntentItemState } from '../../../aiAgent/common/intentPlan.js';
import { centralJobContext } from '../../common/agentCentralConclusion.js';
import { centralWorkers } from '../../common/agentCentralLimits.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';

suite('AI-07 the job of an answer: what the plan is told, its steps and its setting', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const history = [{ role: 'user' as const, text: 'Make both pages blue' }, { role: 'assistant' as const, text: 'The first is blue.' }];
	const timeline = (...states: IntentItemState[]): IIntentTimeline => ({ v: 1, items: states.map((state, i) => ({ n: i + 1, title: `Page ${i + 1}`, doneWhen: '', state })), order: [], entries: [] });

	test('the plan of the next message knows what the last answer did not finish', () => {
		const said = 'User: Make both pages blue\nAI: The first is blue.';
		assert.deepStrictEqual([
			centralJobContext(history, timeline('done', 'failed')),
			centralJobContext(history, timeline('done', 'answered')),
			centralJobContext(history, undefined),
			centralJobContext([], undefined)
		], [`${said}\n\nWhat the last answer worked on:\n- Page 1: done\n- Page 2: NOT finished`, said, said, undefined]);
	});

	test('how many tasks at the same time: as the setting says, the recommended number for anything else', () => {
		assert.deepStrictEqual(['one', 'balanced', 'fast', undefined, 7].map(centralWorkers), [1, 2, 4, 2, 2]);
	});

	test('a model call beside the work: it is said, it is no step, its tokens count; the work is still where it was', () => {
		let now = 0;
		const p = new AgentCentralProgress(20, () => now);
		const usage = (step: number, total: number): AgentLoopEvent => ({ kind: 'usage', step, usage: { input: 10, output: 0 }, total: { input: total, output: 0 }, byModel: { m: { input: total, output: 0 } } });
		const said: string[] = [];
		const at = (what: () => void) => { what(); said.push(p.activityText()); };
		p.handle({ kind: 'step_start', step: 1 }, 'T2 Login page, step 2 of 4');
		at(() => p.handle({ kind: 'thinking', step: 1, text: 'x' }, 'T2 Login page, step 2 of 4'));
		at(() => p.handle({ kind: 'text_delta', step: 1, text: 'x' }, 'T2 Login page, step 2 of 4'));
		at(() => p.handle({ kind: 'tool_call', step: 1, call: { id: '1', name: 'anyagent_write_file', args: {} } }, 'T2 Login page, step 2 of 4'));
		at(() => p.handleBeside({ kind: 'step_start', step: 1 }, 'T2 Login page: preparing the tests'));
		at(() => p.handleBeside(usage(1, 30), 'T2 Login page: preparing the tests'));
		at(() => p.handle({ kind: 'text_delta', step: 2, text: 'x' }));
		assert.deepStrictEqual(said, [
			'T2 Login page, step 2 of 4 · Thinking…', 'T2 Login page, step 2 of 4 · Writing…', 'T2 Login page, step 2 of 4 · Running: Writing a file…',
			'T2 Login page: preparing the tests…', 'T2 Login page, step 2 of 4 · Running: Writing a file…', 'Writing the answer…'
		]);
		assert.deepStrictEqual([p.steps, p.rows.length, p.tokens, p.byModel], [1, 2, 30, { m: { input: 30, output: 0 } }]);
		now = 5000;
		p.addJobRow('Checked the answer: 1 of 1 point right', 'all of it', 2000, 'warning');
		assert.deepStrictEqual(p.toRecord().rows!.at(-1), [3000, 't', 'Checked the answer: 1 of 1 point right', 'warning', 2000, '', 'all of it']);
		p.finish();
		p.addJobRow('late', '', 0);
		p.handleBeside(usage(1, 99), 'late');
		assert.deepStrictEqual([p.rows.length, p.tokens, p.activityText()], [3, 30, '']);
	});
});
