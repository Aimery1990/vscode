/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, IAgentLoopProvider, IAgentLoopRequest } from '../../common/agentLoop.js';
import { actionText, buildFinalEval, chainText, IIntentStepEntry, IntentTracker, MAX_GROUP_CALLS, reasonCounts, isChangeTool, itemProgress, overallProgress, parseDecision, parseFinalEval, parseIntentPlan, parseProgress, resultSentence, stepChain, stripFinalEval, stripStepFields, timelineText, unfixedChangesText, withStepFields } from '../../common/intentPlan.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * UI-190 (ANYAG-0923): each step is a chain Reason -> Expected -> Action -> Result -> Check -> Progress -> Decision,
 * enforced by a gate; wrong changes are flagged, fixed ("fix N") or said "not fixed"; the answer ends with a final
 * evaluation that is parsed, taken out and filled from the steps when parts are missing.
 */
suite('UI-190 thinking chain', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const plan = (n = 1) => parseIntentPlan(JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ title: `Item ${i + 1}`, done_when: 'done' })) }), 'Q').plan;
	const full = { why: 'Because', expect: 'Something' };
	const judged = (verdict: 'met' | 'partly' | 'not', decision: string, extra: Record<string, unknown> = {}) => stripStepFields({ step_why: 'Because', step_expect: 'Something', last_result: `${verdict}: seen`, last_progress: 'half: two of four', last_decision: decision, ...extra }).fields;

	test('Action lines and Result sentences are plain words, never raw JSON', () => {
		assert.strictEqual(actionText('anyagent_read_file', { path: '/a/b/entityDetailEditor.ts', start_line: 1290, end_line: 1320 }), 'Read entityDetailEditor.ts lines 1290-1320');
		assert.strictEqual(actionText('anyagent_search_files', { query: 'agentFolders' }), 'Searched files for "agentFolders"');
		assert.strictEqual(actionText('anyagent_update_ticket', { ticket_id: 'U1-0003', updates: { '/Attributes/Status': 'Done' } }), 'Updated ticket U1-0003 (Status)');
		assert.strictEqual(actionText('anyagent_read_file', { path: 'a.ts', start_line: 3, end_line: 9 }), 'Read a.ts lines 3-9');
		assert.strictEqual(actionText('anyagent_query_workspace_tree', { workspace_id: 'U1-0000' }), 'Query workspace tree (U1-0000)');
		assert.strictEqual(resultSentence('{"success":false,"error":"Ticket U1-0999 was not found."}', 'ok'), 'Failed: Ticket U1-0999 was not found.');
		assert.strictEqual(resultSentence('{"success":true,"data":{"title":"Reader","runs":[1,2,3],"status":"Todo"}}', 'ok'), 'OK: title "Reader", 3 runs, status "Todo"');
		assert.strictEqual(resultSentence('1: a\n2: b\n3: c', 'ok'), 'Got 3 lines');
		assert.strictEqual(resultSentence('src/a.ts:3: x\nsrc/b.ts:9: y', 'ok'), 'Found 2 matches');
		assert.strictEqual(resultSentence('Not run again: you already read lines 1-9 of a.ts', 'blocked'), 'Skipped: the same as an earlier call');
		assert.ok(isChangeTool('anyagent_write_file') && isChangeTool('anyagent_update_ticket') && isChangeTool('anyagent_edit_components') && !isChangeTool('anyagent_read_file') && !isChangeTool('anyagent_run_ticket'));
	});

	test('progress and decision texts (English and Chinese)', () => {
		assert.deepStrictEqual(parseProgress('half: found the cause'), { level: 'half', why: 'found the cause' });
		assert.deepStrictEqual(parseProgress('none'), { level: 'none' });
		assert.deepStrictEqual(parseProgress('大部分：读完了三个文件'), { level: 'most', why: '读完了三个文件' });
		assert.deepStrictEqual(parseProgress('went backwards - the edit broke it'), { level: 'back', why: 'the edit broke it' });
		assert.deepStrictEqual(parseProgress('found the cause'), { level: 'forward', why: 'found the cause' });
		assert.deepStrictEqual(parseDecision('continue: the file has it'), { kind: 'continue', why: 'the file has it' });
		assert.deepStrictEqual(parseDecision('fix 3: the title was set to the wrong text'), { kind: 'fix', fixStep: 3, why: 'the title was set to the wrong text' });
		assert.deepStrictEqual(parseDecision('fix step 2 - wrong ticket'), { kind: 'fix', fixStep: 2, why: 'wrong ticket' });
		assert.deepStrictEqual(parseDecision('修正第 4 步：标题写错了'), { kind: 'fix', fixStep: 4, why: '标题写错了' });
		assert.deepStrictEqual(parseDecision('change: read the work log, because the runs are empty'), { kind: 'change', approach: 'read the work log', why: 'the runs are empty' });
		assert.deepStrictEqual(parseDecision('换方向：改读工作日志，因为 运行记录是空的'), { kind: 'change', approach: '改读工作日志', why: '运行记录是空的' });
		assert.deepStrictEqual(parseDecision('looks fine'), { why: 'looks fine' });
	});

	test('the schemas list step_why and step_expect as required (only fields they got)', () => {
		const r = withStepFields({ type: 'object', properties: { path: { type: 'string' } }, required: ['path'] });
		assert.deepStrictEqual((r.schema as { required: string[] }).required, ['path', 'step_why', 'step_expect']);
		assert.ok(r.added.includes('last_progress') && r.added.includes('last_decision'));
	});

	test('gate: a call without reason / expected is sent back; the re-sent call runs; extra fields are allowed', () => {
		const t = new IntentTracker(plan());
		const r1 = t.gate({}, 1);
		assert.deepStrictEqual(r1, { run: false, message: 'Not run: add step_why, step_expect, then send the same call again.' });
		const r2 = t.gate(stripStepFields({ step_why: 'Because', step_expect: 'X', my_note: 'extra' }).fields, 2);
		assert.deepStrictEqual(r2, { run: true, auto: [] });
		assert.deepStrictEqual(stripStepFields({ step_why: 'Because', step_expect: 'X', my_note: 'extra' }).args, { my_note: 'extra' }, 'an extra field is never refused');
		t.onCall('anyagent_read_file', full, 2, { path: 'a.ts' });
		// the next turn must also judge the previous step: check, progress, decision
		assert.deepStrictEqual(t.gate(full, 3), { run: false, message: 'Not run: add last_result, last_progress, last_decision, then send the same call again.' });
		// a second call of a turn does not judge again
		assert.deepStrictEqual(t.gate(judged('met', 'continue: ok'), 4), { run: true, auto: [] });
		assert.deepStrictEqual(t.gate(full, 4), { run: true, auto: [] });
		assert.deepStrictEqual(t.timeline.gate, { rejected: 2, complied: 2, capped: 0 });
		// a turn whose first call is sent back: its next call must carry the check instead
		const t2 = new IntentTracker(plan());
		t2.onCall('anyagent_read_file', full, 1, { path: 'a.ts' });
		assert.strictEqual(t2.gate(full, 2).run, false);
		assert.strictEqual(t2.gate(full, 2).run, false, 'the second call of that turn is asked for the check too');
	});

	test('gate: after 2 turns sent back the call runs; the missing parts are filled in code and marked', () => {
		const t = new IntentTracker(plan());
		t.onCall('anyagent_read_file', full, 1, { path: 'a.ts' });
		t.onResult(0, 'ok', false, '1: x');
		assert.strictEqual(t.gate({}, 2).run, false);
		assert.strictEqual(t.gate({}, 3).run, false);
		const g = t.gate({}, 4);
		assert.deepStrictEqual(g, { run: true, auto: ['why', 'expect', 'check', 'progress', 'decision'] });
		t.onCall('anyagent_read_file', {}, 4, { path: 'b.ts', start_line: 1, end_line: 5 }, g.run ? g.auto : []);
		const [first, second] = t.timeline.entries as IIntentStepEntry[];
		assert.deepStrictEqual(first.auto, ['check', 'progress', 'decision']);
		assert.deepStrictEqual(first.decision, { kind: 'continue', auto: true });
		assert.deepStrictEqual(second.auto, ['why', 'expect']);
		const lines = chainText(t.timeline, second);
		assert.strictEqual(lines[0], 'Reason: Read b.ts lines 1-5 - auto (the AI did not give it)');
		assert.ok(chainText(t.timeline, first).includes('Check: not given - auto (the AI did not give it)'));
		assert.deepStrictEqual(t.timeline.gate, { rejected: 2, complied: 0, capped: 1 });
		// the count goes back to 0 after a call ran: the next turn may be sent back again
		assert.strictEqual(t.gate({}, 5).run, false);
	});

	test('the chain of a step has the 7 parts in order; the Result comes from the AI\'s check when it gave one', () => {
		const t = new IntentTracker(plan());
		const i = t.onCall('anyagent_read_file', { why: 'Find the save code', expect: 'the save function' }, 1, { path: 'a.ts', start_line: 1, end_line: 40 });
		t.onResult(i, 'ok', false, '1: a\n2: b');
		t.onCall('anyagent_read_file', judged('met', 'continue: the save code is there'), 2, { path: 'b.ts' });
		const e = t.timeline.entries[0] as IIntentStepEntry;
		assert.deepStrictEqual(stepChain(t.timeline, e).map(l => l.part), ['why', 'expect', 'action', 'result', 'check', 'progress', 'decision']);
		assert.deepStrictEqual(chainText(t.timeline, e), ['Reason: Find the save code', 'Expected: the save function', 'Action: Read a.ts lines 1-40', 'Result: seen', 'Check: met', 'Progress: about half done: two of four', 'Decision: Continue: the save code is there']);
		// without the AI's words the Result is made by code (auto)
		const t2 = new IntentTracker(plan());
		t2.onResult(t2.onCall('anyagent_read_file', { why: 'x', expect: 'y' }, 1, { path: 'a.ts' }), 'ok', false, '1: a');
		assert.ok(chainText(t2.timeline, t2.timeline.entries[0] as IIntentStepEntry).includes('Result: Got 1 line (auto)'));
	});

	test('fix: a step decides "fix N": the wrong step shows fixed in the fix step, with why it was wrong and why the fix', () => {
		const t = new IntentTracker(plan());
		t.onResult(t.onCall('anyagent_update_ticket', { why: 'Set the title', expect: 'title changed' }, 1, { ticket_id: 'U1-0003', updates: { '/Title': 'Wrong' } }), 'ok', false, '{"success":true}');
		t.onResult(t.onCall('anyagent_get_ticket_data', judged('met', 'continue: saved'), 2, { ticket_id: 'U1-0003' }), 'ok', false, '{"success":true,"data":{"title":"Wrong"}}');
		t.onResult(t.onCall('anyagent_update_ticket', { ...judged('not', 'fix 1: the title must be Reader, not Wrong'), why: 'Put the right title back' }, 3, { ticket_id: 'U1-0003', updates: { '/Title': 'Reader' } }), 'ok', false, '{"success":true}');
		const [s1, s2, s3] = t.timeline.entries as IIntentStepEntry[];
		assert.deepStrictEqual(s1.wrong, { status: 'wrong', why: 'the title must be Reader, not Wrong', fixedIn: 3 });
		assert.deepStrictEqual(s3.fixes, { step: 1, why: 'the title must be Reader, not Wrong' });
		assert.deepStrictEqual(s2.decision, { kind: 'fix', fixStep: 1, why: 'the title must be Reader, not Wrong', fixedBy: 3 });
		assert.ok(chainText(t.timeline, s1).includes('Wrong - fixed in step 3: the title must be Reader, not Wrong'));
		assert.ok(chainText(t.timeline, s3).includes('Fixing step 1: why it was wrong: the title must be Reader, not Wrong'));
		assert.ok(chainText(t.timeline, s3).includes('Reason: Put the right title back'));
		assert.ok(chainText(t.timeline, s2).includes('Decision: Fix step 1: the title must be Reader, not Wrong (fixed in step 3)'));
		assert.strictEqual(unfixedChangesText(t.timeline), undefined);
	});

	test('not fixed: a change checked "not" is flagged, the AI is asked once, and the answer says it was not fixed', () => {
		const t = new IntentTracker(plan());
		t.onResult(t.onCall('anyagent_update_ticket', full, 1, { ticket_id: 'U1-0004', updates: { '/Status': 'Done' } }), 'ok', false, '{"success":true}');
		t.onCall('anyagent_get_ticket_data', judged('not', 'continue: move on'), 2, { ticket_id: 'U1-0004' });
		const s1 = t.timeline.entries[0] as IIntentStepEntry;
		assert.deepStrictEqual(s1.wrong, { status: 'suspect', signal: 'checked "not": seen' });
		assert.match(t.stepNote(2, false) ?? '', /Step 1 \(Updated ticket U1-0004 \(Status\)\) was checked "not"\. If that change was wrong, send last_decision "fix 1: <why it was wrong>"/);
		assert.match(t.finalReminder() ?? '', /^Not fixed: step 1 \(Updated ticket U1-0004 \(Status\)\) may be wrong: checked "not": seen\. Fix it now/);
		assert.strictEqual(t.finalReminder(), undefined, 'once');
		t.finish('done', true);
		assert.strictEqual(unfixedChangesText(t.timeline), '**Not fixed:** step 1 (Updated ticket U1-0004 (Status)) may be wrong: checked "not": seen. It was not fixed.');
		assert.ok(chainText(t.timeline, s1).some(l => l.startsWith('Possibly wrong - not checked or fixed')));
		assert.deepStrictEqual(t.timeline.final?.wrong, [{ step: 1, act: 'Updated ticket U1-0004 (Status)', why: 'checked "not": seen', suspect: true }]);
		assert.strictEqual(t.timeline.final?.done, false);
	});

	test('a failed change checked "met" is flagged; a false claim marks the failed change; a retry that works is linked', () => {
		const t = new IntentTracker(plan());
		t.onResult(t.onCall('anyagent_update_ticket', full, 1, { ticket_id: 'U1-0999', updates: { '/Status': 'Done' } }), 'failed', false, '{"success":false,"error":"Ticket U1-0999 was not found."}');
		t.onCall('anyagent_get_ticket_data', judged('met', 'continue: done'), 2, { ticket_id: 'U1-0001' });
		const s1 = t.timeline.entries[0] as IIntentStepEntry;
		assert.strictEqual(s1.got, 'Failed: Ticket U1-0999 was not found.');
		assert.deepStrictEqual(s1.wrong, { status: 'suspect', signal: 'it failed, but was checked met', failed: true });
		assert.ok(t.onFalseClaim('The status of U1-0999 is now Done.'));
		assert.strictEqual(s1.wrong?.signal, 'it failed, but the answer says it succeeded: "The status of U1-0999 is now Done."');
		// a retry on the same target that works fixes a failed change
		const t2 = new IntentTracker(plan());
		t2.onResult(t2.onCall('anyagent_write_file', full, 1, { path: 'a.ts', content: 'x' }), 'failed', false, 'Tool execution error: no permission');
		t2.onResult(t2.onCall('anyagent_write_file', judged('not', 'continue: try again'), 2, { path: 'a.ts', content: 'x' }), 'ok', false, '{"success":true}');
		const [f1, f2] = t2.timeline.entries as IIntentStepEntry[];
		assert.deepStrictEqual([f1.wrong?.fixedIn, f1.wrong?.failed, f2.fixes], [2, true, { step: 1, auto: true }]);
		assert.ok(chainText(t2.timeline, f1).includes('Failed - done again in step 2: Failed: no permission'));
	});

	test('a later change that overwrites or reverts an earlier one is flagged and linked both ways; the AI\'s reason is kept', () => {
		const t = new IntentTracker(plan());
		t.onResult(t.onCall('anyagent_edit_file', full, 1, { path: 'a.ts', old_text: 'const a = 1;', new_text: 'const a = 2; // new' }), 'ok', false, '{"success":true}');
		t.onResult(t.onCall('anyagent_edit_file', judged('met', 'continue: ok'), 2, { path: 'a.ts', old_text: 'const a = 2; // new', new_text: 'const a = 1;' }), 'ok', false, '{"success":true}');
		const [s1, s2] = t.timeline.entries as IIntentStepEntry[];
		assert.deepStrictEqual(s1.wrong, { status: 'suspect', signal: 'step 2 reverted it', fixedIn: 2, fixAuto: true });
		assert.deepStrictEqual(s2.fixes, { step: 1, auto: true });
		assert.match(t.stepNote(2, false) ?? '', /\[step 2 = Edited a\.ts\]\nStep 2 reverted what step 1 \(Edited a\.ts\) changed\./);
		// the AI then says why step 1 was wrong: the fix stays step 2
		t.onCall('anyagent_read_file', judged('met', 'fix 1: a must stay 1, the tests use it'), 3, { path: 'a.ts' });
		assert.deepStrictEqual(s1.wrong, { status: 'wrong', signal: 'step 2 reverted it', fixedIn: 2, fixAuto: false, why: 'a must stay 1, the tests use it' });
		assert.deepStrictEqual(s2.fixes, { step: 1, why: 'a must stay 1, the tests use it' });
		// two edits of different parts of one file are not flagged
		const t2 = new IntentTracker(plan());
		t2.onResult(t2.onCall('anyagent_edit_file', full, 1, { path: 'a.ts', old_text: 'function one() {}', new_text: 'function one() { return 1; }' }), 'ok');
		t2.onResult(t2.onCall('anyagent_edit_file', judged('met', 'continue'), 2, { path: 'a.ts', old_text: 'function two() {}', new_text: 'function two() { return 2; }' }), 'ok');
		assert.ok(!(t2.timeline.entries[0] as IIntentStepEntry).wrong);
	});

	test('change direction: the decision is shown as the new approach before the next step', () => {
		const t = new IntentTracker(plan());
		t.onCall('anyagent_read_run_log', full, 1, { ticket_id: 'U1-0001' });
		t.onCall('anyagent_get_ticket_history', judged('not', '换方向：改读工作日志，因为 运行记录是空的'), 2, { ticket_id: 'U1-0001' });
		const re = t.timeline.entries[1];
		assert.deepStrictEqual(re, { k: 'replan', item: 1, approach: '改读工作日志', why: '运行记录是空的', byModel: true, fromStep: 1 });
		assert.ok(chainText(t.timeline, t.timeline.entries[0] as IIntentStepEntry).includes('Decision: Change direction: 改读工作日志, because 运行记录是空的'));
	});

	test('final evaluation: the [eval] block is read and taken out of the answer; missing parts are filled from the steps (auto)', () => {
		const answer = 'Conclusion: done.\n\n1. Read.\n\n[eval]\nitem 1: met: both tickets read; progress: done\nconclusion 1: Both tickets hold the reader task.\nlast: met: the second ticket had it; progress: done: all read\ndone: yes: everything asked is answered\nnext: done\n[/eval]';
		assert.strictEqual(stripFinalEval(answer), 'Conclusion: done.\n\n1. Read.');
		const p = parseFinalEval(answer)!;
		assert.deepStrictEqual(p.items.get(1), { verdict: 'met', why: 'both tickets read', progress: 'done', conclusion: 'Both tickets hold the reader task.' });
		assert.deepStrictEqual(p.last, { verdict: 'met', why: 'the second ticket had it', progress: 'done', progressWhy: 'all read' });
		assert.deepStrictEqual(p.done, { yes: true, why: 'everything asked is answered' });
		assert.deepStrictEqual(p.next, { kind: 'done' });
		assert.deepStrictEqual(parseFinalEval('x\n[eval]\nnext: new direction: read the logs, because the tickets are empty\n[/eval]')!.next, { kind: 'new', text: 'read the logs, the tickets are empty' });
		assert.deepStrictEqual(parseFinalEval('x\n[eval]\nnext: continue: item 2 is left\n[/eval]')!.next, { kind: 'continue', text: 'item 2 is left' });

		const t = new IntentTracker(plan(2));
		t.onResult(t.onCall('anyagent_read_file', { ...full, item: 1 }, 1, { path: 'a.ts' }), 'ok', false, '1: a');
		assert.strictEqual(t.onAnswer(answer), 'Conclusion: done.\n\n1. Read.');
		const last = t.timeline.entries[0] as IIntentStepEntry;
		assert.deepStrictEqual([last.verdict, last.progress], ['met', { level: 'done', why: 'all read' }]);
		t.finish('done', true);
		const f = t.timeline.final!;
		assert.deepStrictEqual(f.items[0], { n: 1, check: 'met', why: 'both tickets read', progress: 'done', conclusion: 'Both tickets hold the reader task.' }, 'the AI\'s own check, progress and the item\'s answer');
		assert.deepStrictEqual(f.items[1], { n: 2, check: 'met', progress: 'done', auto: true }, 'item 2 was not in the block: filled from its state (answered)');
		assert.deepStrictEqual([f.done, f.doneWhy, f.next], [true, 'everything asked is answered', { kind: 'done' }]);
		// no block at all: everything from the steps
		const t2 = new IntentTracker(plan(2));
		t2.onCall('anyagent_read_file', { ...full, item: 1, done: { item: 1, evidence: 'read' } }, 1, { path: 'a.ts' });
		t2.finish('max_steps', false);
		const f2 = buildFinalEval(t2.timeline, undefined);
		assert.deepStrictEqual([f2.done, f2.doneAuto, f2.next], [false, true, { kind: 'continue', text: 'item 2', auto: true }]);
		assert.ok(timelineText(t2.timeline).includes('  Conclusion: read (auto)\n    Check: met: read; Progress: item done (auto)'), 'the conclusion under its item: the evidence, marked auto');
	});

	test('progress: items done of all items; per item the steps by their check (nothing made up)', () => {
		const t = new IntentTracker(plan(3));
		t.onCall('a', { ...full, item: 1 }, 1);
		t.onCall('b', { ...judged('met', 'continue'), item: 1 }, 2);
		t.onCall('c', { ...judged('not', 'continue', { item_done: '1: read' }), item: 1 }, 3);
		assert.deepStrictEqual(overallProgress(t.timeline), { done: 1, total: 3, text: '1 of 3 items done' });
		const p = itemProgress(t.timeline, 1);
		assert.deepStrictEqual([p.steps, p.met, p.partly, p.not, p.text], [3, 1, 0, 1, '3 steps: 1 met, 0 partly, 1 not']);
		assert.deepStrictEqual(p.last, { level: 'half', why: 'two of four' });
	});

	test('parallel calls of one turn share the next check and progress; the decision goes to the newest; a step checked by [eval] still gets its decision', () => {
		const t = new IntentTracker(plan());
		t.onCall('anyagent_read_file', full, 1, { path: 'a.ts' });
		t.onCall('anyagent_read_file', full, 1, { path: 'b.ts' });
		t.onCall('anyagent_read_file', judged('met', 'continue: both read'), 2, { path: 'c.ts' });
		const [a, b] = t.timeline.entries as IIntentStepEntry[];
		assert.deepStrictEqual([a.verdict, b.verdict, a.progress?.level, b.progress?.level], ['met', 'met', 'half', 'half']);
		assert.deepStrictEqual([a.decision, b.decision?.kind], [undefined, 'continue']);
		// an answer's [eval] checked the last step; the AI was sent back and goes on: the decision still lands on it
		const t2 = new IntentTracker(plan());
		t2.onCall('anyagent_read_file', full, 1, { path: 'a.ts' });
		t2.onAnswer('Answer.\n[eval]\nlast: met: read; progress: done\n[/eval]');
		t2.onCall('anyagent_read_file', judged('met', 'continue: check one more name'), 3, { path: 'b.ts' });
		const s = t2.timeline.entries[0] as IIntentStepEntry;
		assert.deepStrictEqual([s.verdict, s.verdictWhy, s.progress?.level, s.decision], ['met', 'read', 'done', { kind: 'continue', why: 'check one more name' }]);
	});

	test('"fix N" about a read (e.g. a failed read done again) is a plain decision: no wrong-change mark', () => {
		const t = new IntentTracker(plan());
		t.onResult(t.onCall('anyagent_read_run_log', full, 1, { ticket_id: 'U1-0001' }), 'failed', false, '{"success":false,"error":"no runs yet"}');
		t.onCall('anyagent_read_run_log', judged('not', 'fix 1: add the missing fields'), 2, { ticket_id: 'U1-0001' });
		const s1 = t.timeline.entries[0] as IIntentStepEntry;
		assert.strictEqual(s1.wrong, undefined);
		assert.ok(chainText(t.timeline, s1).includes('Decision: Fix step 1: add the missing fields'));
	});

	test('"same as above": reads with one purpose share one reason (one group, one check); the limits', () => {
		const same = (extra: Record<string, unknown> = {}) => stripStepFields({ step_why: '同上', step_expect: 'same as above', ...extra }).fields;
		const t = new IntentTracker(plan(2));
		const read = (path: string, f: ReturnType<typeof same>, step: number) => {
			const g = t.gate(f, step, 'anyagent_read_file');
			if (g.run) {
				t.onCall('anyagent_read_file', f, step, { path });
			}
			return g.run;
		};
		assert.strictEqual(read('a.ts', same(), 1), false, 'no step with a real reason before it');
		assert.ok(read('a.ts', stripStepFields({ step_why: 'Read the four files for an overview', step_expect: 'their exports' }).fields, 1));
		assert.ok(read('b.ts', same(), 1) && read('c.ts', same(), 1) && read('d.ts', same(), 1));
		const steps = t.timeline.entries as IIntentStepEntry[];
		assert.deepStrictEqual(steps.map(e => [e.no, e.group, !!e.same]), [[1, 1, false], [2, 1, true], [3, 1, true], [4, 1, true]]);
		assert.ok(chainText(t.timeline, steps[2]).includes('Reason: Read the four files for an overview (same as above)'));
		// the next turn continues the group without a check (5 calls at most); a 6th is refused
		assert.ok(read('e.ts', same(), 2), 'a group may go on into the next turn, its check comes after it');
		assert.strictEqual(steps.length, 5);
		assert.strictEqual(MAX_GROUP_CALLS, 5);
		assert.strictEqual(read('f.ts', same(), 2), false, 'at most 5 calls in a group');
		// the check after the group goes to all its calls
		assert.ok(read('g.ts', judged('met', 'continue: the overview is clear'), 3));
		assert.deepStrictEqual(steps.slice(0, 5).map(e => e.verdict), ['met', 'met', 'met', 'met', 'met']);
		assert.deepStrictEqual(reasonCounts(t.timeline), { own: 2, same: 4, auto: 0, text: 'Reasons: 2 own · 4 "same as above" · 0 filled in automatically' });
		// never on a change; never for another item; not two turns later
		assert.strictEqual(t.gate(same(), 4, 'anyagent_write_file').run, false, 'a change needs its own reason');
		const t2 = new IntentTracker(plan(2));
		t2.onCall('anyagent_read_file', { ...full, item: 1 }, 1, { path: 'a.ts' });
		assert.strictEqual(t2.gate(same({ plan_item: 2 }), 1, 'anyagent_read_file').run, false, 'another item');
		assert.strictEqual(t2.gate({ ...same(), verdict: 'met', progress: { level: 'little' }, decision: { kind: 'continue' } }, 3, 'anyagent_read_file').run, false, 'the group began two turns ago');
		const t3 = new IntentTracker(plan());
		t3.onCall('anyagent_write_file', full, 1, { path: 'a.ts' });
		assert.strictEqual(t3.gate(same(), 1, 'anyagent_read_file').run, false, 'not after a change');
		const msg = (t3.gate(same(), 1, 'anyagent_read_file') as { message: string }).message;
		assert.match(msg, /^Not run: "same as above" needs a full step_why right before it/);
	});

	test('"same as below" only when a later call of the same turn gives the reason; it joins that call\'s group', () => {
		const t = new IntentTracker(plan());
		const below = stripStepFields({ step_why: '同下', step_expect: '同下' }).fields;
		assert.strictEqual(t.gate(below, 1, 'anyagent_read_file', false).run, false);
		assert.ok(t.gate(below, 1, 'anyagent_read_file', true).run);
		t.onCall('anyagent_read_file', below, 1, { path: 'a.ts' });
		t.onCall('anyagent_read_file', { why: '读两个文件看结构', expect: '导出的名字' }, 1, { path: 'b.ts' });
		const [a, b] = t.timeline.entries as IIntentStepEntry[];
		assert.deepStrictEqual([a.group, a.same, b.group, b.same], [2, true, 2, undefined]);
		assert.ok(chainText(t.timeline, a).includes('Reason: 读两个文件看结构 (same as above)'));
	});

	// ----- the loop engine -----

	const own: IAgentLoopProvider = { providerId: 'custom-openai', model: 'qwen3-coder', apiKey: 'sk-test-secret-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
	const tools = [
		{ name: 'anyagent_update_ticket', description: 'update', inputSchema: { type: 'object', properties: { ticket_id: { type: 'string' }, updates: { type: 'object' } } } },
		{ name: 'anyagent_get_ticket_data', description: 'read', inputSchema: { type: 'object', properties: { ticket_id: { type: 'string' } } } }
	];
	const req = (over: Partial<IAgentLoopRequest> = {}): IAgentLoopRequest => ({ provider: own, systemPrompt: 'SYS', userMessage: 'Q', tools, effort: 'default' as AgentEffort, maxSteps: 30, ...over });
	const msgs = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]);
	const PLAN1 = { text: '{"items":[{"title":"Rename the ticket","done_when":"title is Reader"}]}' };

	test('engine: a call without its parts is not run (short tool error), the re-sent call runs; the plan block asks for the 7 parts and the [eval] block', async () => {
		const ran: string[] = [];
		const replies: ScriptedReply[] = [
			{ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'U1-0001' } }] },
			{ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'U1-0001', step_why: 'Read it', step_expect: 'its title' } }] },
			{ text: 'Done.\n[eval]\nitem 1: met: read; progress: done\nlast: met: title seen; progress: done\ndone: yes: answered\nnext: done\n[/eval]' }
		];
		const transport = new FakeLlmTransport(replies, { plan: () => PLAN1 });
		const result = await runAgentLoop(transport, req({ intent: { request: 'Q' } }), { invokeTool: async c => { ran.push(String(c.args.ticket_id)); return { text: '{"success":true,"data":{"title":"Reader"}}' }; } }, CancellationToken.None);
		assert.deepStrictEqual(ran, ['U1-0001']);
		assert.strictEqual(String(msgs(transport.requests[1]).find(m => m.role === 'tool')!.content), 'Not run: add step_why, step_expect, then send the same call again.');
		assert.ok(String(msgs(transport.requests[0]).at(-1)!.content).includes('last_decision "continue: <why>" or "fix <step number>: <why that step was wrong>"'));
		assert.ok(String(msgs(transport.requests[0]).at(-1)!.content).includes('End the final answer with:\n[eval]'));
		assert.strictEqual(result.finalText, 'Done.', 'the [eval] block is taken out');
		const t = result.intent!;
		assert.deepStrictEqual(t.gate, { rejected: 1, complied: 1, capped: 0 });
		assert.deepStrictEqual(t.final?.next, { kind: 'done' });
		const s = t.entries[0] as IIntentStepEntry;
		assert.deepStrictEqual([s.verdict, s.got, s.auto, s.decision], ['met', 'OK: title "Reader"', undefined, { kind: 'continue', auto: true }], 'the answer is the last step\'s decision (auto, not a gap)');
	});

	test('engine: a wrong change not fixed: the model is told once before its answer; the timeline keeps it "not fixed"', async () => {
		const step = (args: Record<string, unknown>, name = 'anyagent_update_ticket'): ScriptedReply => ({ tools: [{ name, args: { step_why: 'w', step_expect: 'e', ...args } }] });
		const replies: ScriptedReply[] = [
			step({ ticket_id: 'U1-0003', updates: { '/Title': 'Wrong' } }),
			step({ ticket_id: 'U1-0003', last_result: 'not: the title is Wrong', last_progress: 'back', last_decision: 'continue: later' }, 'anyagent_get_ticket_data'),
			{ text: 'Renamed.' },
			{ text: 'Renamed, but step 1 set a wrong title and was not fixed.' }
		];
		const transport = new FakeLlmTransport(replies, { plan: () => PLAN1 });
		let sentBack = 0;
		const result = await runAgentLoop(transport, req({ intent: { request: 'Q' } }), { invokeTool: async () => ({ text: '{"success":true}' }), onAnswerSentBack: () => sentBack++ }, CancellationToken.None);
		assert.strictEqual(sentBack, 1, 'the caller lets the next answer replace the first one');
		const told = transport.requests.map(r => String(msgs(r).at(-1)!.content)).filter(x => x.startsWith('Not fixed: step 1'));
		assert.strictEqual(told.length, 1);
		assert.strictEqual(result.finalText, 'Renamed, but step 1 set a wrong title and was not fixed.');
		assert.match(unfixedChangesText(result.intent!) ?? '', /^\*\*Not fixed:\*\* step 1 \(Updated ticket U1-0003 \(Title\)\) may be wrong: checked "not": the title is Wrong\. It was not fixed\.$/);
	});

	test('engine: the completion check\'s false claim flags the failed change step', async () => {
		const replies: ScriptedReply[] = [
			{ tools: [{ name: 'anyagent_update_ticket', args: { ticket_id: 'U1-0999', updates: { '/Status': 'Done' }, step_why: 'w', step_expect: 'e' } }] },
			{ text: 'The status is now Done.' },
			{ text: 'The status is now Done.' }
		];
		const transport = new FakeLlmTransport(replies, { plan: () => PLAN1 });
		let n = 0;
		const result = await runAgentLoop(transport, req({ intent: { request: 'Q' } }), {
			invokeTool: async () => ({ text: '{"success":false,"error":"not found"}', isError: true }),
			onAnswer: () => ++n === 1 ? { falseClaim: 'The status is now Done.' } : undefined
		}, CancellationToken.None);
		const s = result.intent!.entries[0] as IIntentStepEntry;
		assert.strictEqual(s.wrong?.signal, 'it failed, but the answer says it succeeded: "The status is now Done."');
	});
	test('CI-232: the frame is English even when the AI writes Chinese; an old record saved with zh: true shows it in English too', () => {
		const zhPlan = parseIntentPlan(JSON.stringify({ items: [{ title: '检查读取器', done_when: '有运行结果' }, { title: '给出建议', done_when: '写出建议' }], order: [2, 1], order_why: '因为建议决定检查重点' }), 'Q').plan;
		const t = new IntentTracker(zhPlan);
		const i = t.onCall('anyagent_read_file', { item: 1, why: '读代码看结构', expect: '导出的名字' }, 1, { path: 'a.ts', start_line: 1, end_line: 9 });
		t.onResult(i, 'ok', false, '1: a\n2: b');
		t.onCall('anyagent_update_ticket', { item: 1, why: '改状态', expect: '状态是 Done', verdict: 'met', verdictWhy: '看到了导出', progress: { level: 'half', why: '读完一半' }, decision: { kind: 'continue', why: '继续' } }, 2, { ticket_id: 'U1-0004', updates: { '/Attributes/Status': 'Done' } });
		t.finish('max_steps', false);
		for (const timeline of [t.timeline, { ...t.timeline, zh: true }]) {
			const text = timelineText(timeline);
			// AI content stays Chinese
			for (const own of ['检查读取器', '有运行结果', '建议决定检查重点', '读代码看结构', '导出的名字', '看到了导出', '读完一半']) {
				assert.ok(text.includes(own), own);
			}
			// every frame word is English, with English punctuation
			const frame = text.replace(/检查读取器|给出建议|有运行结果|写出建议|建议决定检查重点|读代码看结构|导出的名字|看到了导出|读完一半|改状态|状态是 Done|继续/g, '');
			assert.ok(!/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(frame), frame);
			assert.ok(text.startsWith('I understood you want:\n1. 检查读取器 ['), text);
			assert.ok(text.includes('(done when: 有运行结果)'));
			assert.ok(text.includes('Order: 2 → 1, because 建议决定检查重点'), 'no doubled "because"');
			assert.ok(text.includes('Action: Read a.ts lines 1-9'));
			assert.ok(text.includes('Progress: about half done: 读完一半'));
			assert.ok(text.includes('Final check'));
			assert.match(text, /Request done: no: item 1, item 2 \(auto\)/);
		}
		// an old record whose auto final texts were saved in Chinese: they are made again in English
		const old = { ...t.timeline, zh: true, final: { ...t.timeline.final!, doneWhy: '第 1 项、第 2 项', next: { kind: 'continue' as const, text: '第 1 项、第 2 项', auto: true } } };
		assert.ok(!timelineText(old).includes('第 1 项'));
		assert.ok(timelineText(old).includes('Next: continue: item 1, item 2 (auto)'));
	});
});
