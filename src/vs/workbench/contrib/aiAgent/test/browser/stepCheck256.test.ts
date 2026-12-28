/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { IAgentLoopRequest, IAgentToolOutcome } from '../../common/agentLoop.js';
import { formatCommandResult } from '../../common/codingTools.js';
import { chainText, entryText, IIntentPlan, IIntentStepEntry, IntentTracker, stepVerdict, stripStepFields } from '../../common/intentPlan.js';
import { parseStepChecks, resultFact, STEP_CHECK_BATCH } from '../../common/stepCheck.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

suite('CI-256 a check is measured against what the step expected', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const RUN = 'anyagent_run_command';
	const READ = 'anyagent_read_file';
	const EDIT = 'anyagent_edit_file';
	const f = (extra: Record<string, unknown> = {}) => stripStepFields({ step_why: 'Because', step_expect: 'The page is shown', ...extra }).fields;
	const judged = (last: string, extra: Record<string, unknown> = {}) => f({ last_result: last, last_progress: 'half', last_decision: 'continue: go on', ...extra });
	const plan = (n = 1): IIntentPlan => ({ items: Array.from({ length: n }, (_, i) => ({ title: `Item ${i + 1}`, doneWhen: 'it works', output: 'change' as const })), order: Array.from({ length: n }, (_, i) => i + 1) });
	const tracker = (n = 1) => new IntentTracker(plan(n), undefined, false, true);
	const result = (stdout: string, o: { exit?: number; timedOut?: boolean; command?: string } = {}) => JSON.stringify(formatCommandResult({ exitCode: o.exit ?? 0, stdout, stderr: '', durationMs: 5, timedOut: !!o.timedOut }, o.command ?? 'npm test', '/proj', 300), undefined, 2);
	const steps = (t: IntentTracker) => t.timeline.entries.filter((e): e is IIntentStepEntry => e.k === 'step');
	const run = (t: IntentTracker, turn: number, last: string | undefined, text: string, extra: Record<string, unknown> = {}) => t.onResult(t.onCall(RUN, last ? judged(last, extra) : f(extra), turn, { command: 'npm test' }), 'ok', text);

	test('the facts of a command result: exit code, stopped by the time limit, could not start; nothing for a good one', () => {
		assert.strictEqual(resultFact(result('fine')), undefined);
		assert.deepStrictEqual(resultFact(result('', { exit: 1 })), { exit: 1 });
		assert.match(resultFact(result('', { exit: 137, timedOut: true }))!.stopped!, /time limit of 300 s/);
		assert.deepStrictEqual(resultFact(result('', { exit: -1 })), { stopped: 'could not start' });
		assert.deepStrictEqual(resultFact(result('x'.repeat(9000), { exit: 2 }).slice(0, 3000)), { exit: 2 }, 'a cut result');
		assert.deepStrictEqual(resultFact(result('"exit_code": 0', { exit: 3, command: 'echo "exit_code": 9' })), { exit: 3 }, 'text inside a value is no field');
		assert.strictEqual(resultFact('{"success":false,"error":"no such ticket"}'), undefined);
	});

	test('last_result can name its steps; an ordinary check is read as before', () => {
		assert.deepStrictEqual(parseStepChecks('12 met: it shows; 13 not: undefined'), [{ no: 12, verdict: 'met', why: 'it shows' }, { no: 13, verdict: 'not', why: 'undefined' }]);
		assert.deepStrictEqual(parseStepChecks('step 4: partly: two; three of five\n5 met'), [{ no: 4, verdict: 'partly', why: 'two; three of five' }, { no: 5, verdict: 'met' }]);
		assert.deepStrictEqual(['met: 441 changed one line', 'not: 3 errors', '3 errors left', 'met'].map(parseStepChecks), [[], [], [], []]);
		assert.deepStrictEqual(judged('met: 441 changed one line').verdict, 'met');
	});

	test('a check goes to the call before, also when the next call goes on with another item', () => {
		const t = tracker(2);
		t.onResult(t.onCall(READ, f({ plan_item: 2 }), 1, { path: 'b.ts' }), 'ok', 'b');
		t.onResult(t.onCall(EDIT, judged('met: b read', { plan_item: 1 }), 2, { path: 'a.ts' }), 'ok', 'a');
		t.onCall(READ, judged('met: a.ts is changed', { plan_item: 2 }), 3, { path: 'c.ts' });
		assert.deepStrictEqual(steps(t).map(s => s.verdictWhy), ['b read', 'a.ts is changed', undefined], 'before CI-256 the second check was lost: it was looked for at item 2');
	});

	test('several calls in one step: each gets its own check by number; an unnumbered one is only for the last call', () => {
		const three = () => {
			const t = tracker();
			t.onResult(t.onCall(READ, f(), 1, { path: 'a.ts' }), 'ok', 'a');
			t.onResult(t.onCall(EDIT, f(), 1, { path: 'a.ts' }), 'ok', 'a');
			t.onResult(t.onCall(RUN, f(), 1, { command: 'npm test' }), 'ok', result('undefined'));
			return t;
		};
		const t = three();
		assert.match(t.stepNote(1, false)!, /^\[step 1 = Read a\.ts\] \[step 2 = Edited a\.ts\] \[step 3 = Ran the command "npm test"\] Check each by its number: last_result "1 met: <why>; 2 not: <why>"\.$/);
		const numbered = judged('2 met: edited; 3 not: still undefined');
		assert.deepStrictEqual(t.gate(numbered, 2, READ), { run: true, auto: [] });
		t.onCall(READ, numbered, 2, { path: 'b.ts' });
		assert.deepStrictEqual(steps(t).map(s => s.verdict), [undefined, 'met', 'not', undefined]);
		assert.strictEqual(steps(t)[2].decision?.kind, 'continue');
		const t2 = three();
		t2.onCall(READ, judged('not: still undefined'), 2, { path: 'b.ts' });
		assert.deepStrictEqual(steps(t2).map(s => s.verdict), [undefined, undefined, 'not', undefined]);
	});

	test('a command stopped by its time limit is never met; the model is told and the "not" counts for the next approach', () => {
		const t = tracker();
		run(t, 1, undefined, result('', { exit: 137, timedOut: true }));
		run(t, 2, 'met: the page is shown', result('', { exit: 137, timedOut: true }));
		const [s] = steps(t);
		assert.deepStrictEqual([s.verdict, s.corrected?.said, s.progress?.level], ['not', 'met', 'none']);
		assert.match(t.stepNote(2, false)!, /Step 1 counts as not met, not as met: stopped after the time limit of 300 s .* It expected: The page is shown\./);
		assert.match(entryText(t.timeline, s), /not met: stopped after the time limit.*\(the AI had checked it "met"\)/);
		assert.ok(chainText(t.timeline, s).some(l => /^Check: not met: stopped .*\(the AI had checked it "met"\)$/.test(l)));
		assert.strictEqual(t.replanDue(), undefined);
		t.onCall(READ, judged('met: now it is shown'), 3, { path: 'a.ts' });
		assert.strictEqual(t.replanDue()?.item, 1, 'two in a row did not meet their expectation, whatever the AI said');
	});

	test('"met" with a result that shows something else is found by the comparison and corrected; its pass no longer counts', () => {
		const t = tracker();
		for (let i = 1; i <= STEP_CHECK_BATCH; i++) {
			t.onResult(t.onCall(RUN, i === 1 ? f() : judged('met: the check ran'), i, { command: `node check${i}.mjs` }), 'ok', result(`pdfjsLib undefined (${i})`), { passed: `node check${i}.mjs` });
			assert.strictEqual(t.checkDue(), undefined, 'a few at a time');
		}
		t.onCall(READ, judged('met: pdfjsLib is still undefined'), 9, { path: 'a.ts' });
		const due = t.checkDue()!;
		assert.deepStrictEqual([due.ask, due.steps.length, /pdfjsLib undefined/.test(due.steps[0].result!)], [[1, 2, 3], 3, true]);
		t.applyCheck(due, { steps: [{ step: 1, check: 'met', why: 'fine' }, { step: 2, check: 'not', why: 'the library is undefined' }, { step: 3, check: 'not', why: 'the library is undefined' }, { step: 77, check: 'not', why: 'no such step' }] });
		assert.deepStrictEqual(steps(t).map(stepVerdict), ['met', 'not', 'not', undefined]);
		assert.deepStrictEqual(t.timeline.items[0].made?.checks, ['node check1.mjs']);
		assert.strictEqual(t.replanDue()?.item, 1);
		assert.strictEqual(t.checkDue(), undefined);
		// the AI cannot simply set it back
		t.onCall(READ, judged('3 met: it is fine'), 10, { path: 'b.ts' });
		assert.strictEqual(steps(t)[2].verdict, 'not');
	});

	test('an exit code above 0 is compared at once; when it was expected, the same command is not asked about again', () => {
		const t = tracker();
		run(t, 1, undefined, result('0', { exit: 1, command: 'grep -c error log' }));
		run(t, 2, 'met: no errors', result('0', { exit: 1, command: 'grep -c error log' }));
		const due = t.checkDue()!;
		assert.deepStrictEqual(due.ask, [1]);
		t.applyCheck(due, { steps: [{ step: 1, check: 'met', why: 'no match was expected' }] });
		assert.strictEqual(steps(t)[0].verdict, 'met');
		assert.strictEqual(t.stepNote(2, false), undefined);
		run(t, 3, 'met: no errors', result('0', { exit: 1, command: 'grep -c error log' }));
		assert.strictEqual(t.checkDue(), undefined);
		// without a usable reply the AI is asked itself, once
		run(t, 4, 'met', result('2 failing', { exit: 2 }));
		t.onCall(READ, judged('met: tests ran'), 5, { path: 'a.ts' });
		t.applyCheck(t.checkDue()!, undefined);
		assert.match(t.stepNote(5, false)!, /Step 4 ended with exit code 2, but you checked it "met"\. It expected: The page is shown\. If that did not come back, send last_result "4 not: <why>"\./);
		assert.strictEqual(t.checkDue(), undefined);
		t.onCall(READ, judged('4 not: two tests fail'), 6, { path: 'b.ts' });
		assert.strictEqual(steps(t)[3].verdict, 'not');
	});

	test('a run where every check is right: few extra calls, further and further apart; reads and edits cost none', () => {
		const t = tracker();
		let calls = 0;
		for (let i = 1; i <= 120; i++) {
			const tool = [READ, EDIT, RUN][i % 3];
			t.onResult(t.onCall(tool, i === 1 ? f() : judged('met: as expected'), i, tool === RUN ? { command: 'npm test' } : { path: 'a.ts' }), 'ok', tool === RUN ? result(`ok ${i}`) : 'text');
			const due = t.checkDue();
			if (due) {
				calls++;
				t.applyCheck(due, { steps: [], nearer: { yes: true, step: due.to } });
			}
		}
		assert.strictEqual(calls, 4, '40 commands: after 3, 9 and 21 of them, and once after 40 steps (CI-255)');
	});

	test('in the loop: the comparison is a call without tools; the model gets the corrected check; a failed call never stops the run', async () => {
		const go = async (check: ScriptedReply) => {
			const call = (command: string, last?: string): ScriptedReply => ({ tools: [{ name: RUN, args: { command, step_why: 'try it', step_expect: 'the first page', ...(last ? { last_result: last, last_progress: 'half', last_decision: 'continue: next' } : {}) } }] });
			const llm = new FakeLlmTransport([call('c1'), call('c2', 'met: ran'), call('c3', 'met: ran'), call('c4', 'met: pdfjsLib is undefined'), { text: 'END' }], { plan: () => ({ text: '{"items":[{"title":"Show the PDF","done_when":"the first page is shown","output":"change"}]}' }), stepFields: 'as-is', check: () => check });
			const request: IAgentLoopRequest = { provider: { providerId: 'custom-openai', model: 'm', apiKey: 'key-of-test', baseUrl: 'https://llm.example.com/v1' }, systemPrompt: 's', userMessage: 'u', tools: [{ name: RUN, description: 'd', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } }], effort: 'default', maxSteps: 20, intent: { request: 'Show the PDF' } };
			let n = 0;
			const r = await runAgentLoop(llm, request, { invokeTool: async (): Promise<IAgentToolOutcome> => ({ text: result(`pdfjsLib undefined ${++n}`) }), noProgress: { repeated: () => undefined, restart: () => { } } }, CancellationToken.None);
			return { r, llm };
		};
		const { r, llm } = await go({ text: '{"steps":[{"step":3,"check":"not","why":"pdfjsLib is undefined"}]}' });
		assert.strictEqual(llm.checkRequests.length, 1);
		assert.strictEqual(llm.checkRequests[0].body.tools, undefined);
		const sent = JSON.stringify(llm.checkRequests[0].body);
		assert.ok(sent.includes('expected: the first page') && sent.includes('pdfjsLib undefined 3') && sent.includes('Check steps 1, 2, 3 now'));
		assert.match(JSON.stringify(llm.requests.at(-1)!.body.messages), /Step 3 counts as not met, not as met: pdfjsLib is undefined\. It expected: the first page\./);
		assert.strictEqual((r.intent!.entries[2] as IIntentStepEntry).corrected?.said, 'met');
		const failed = await go({ status: 500, error: 'busy' });
		assert.strictEqual(failed.r.stopReason, 'done');
		assert.match(failed.r.notices.join('\n'), /Could not compare the last steps with what they expected\.\n\nOriginal error: [\s\S]*busy/);
	});
});
