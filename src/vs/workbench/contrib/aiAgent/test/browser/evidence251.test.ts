/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { commandChangeItem, fileChangeItem } from '../../common/aiAgentChanges.js';
import { confirmFalseClaim, DID_MAX_CHARS, falseClaimSentence, runActivityList, unsureClaimSentence } from '../../common/completionCheck.js';
import { isSameFile } from '../../common/fileProgress.js';
import { buildFinalEval, chainText, entryText, finalEvalLines, IIntentStepEntry, IntentTracker, itemProgress, parseIntentPlan, stepVerdict, stripStepFields, unfixedChangesText } from '../../common/intentPlan.js';
import { effectText, newCommits, parseGitState, RunEvidence } from '../../common/runEvidence.js';

/*
 * CI-251 (ANYAG-1025): the real case in small: edits of one file that failed, then done by commands (scripts), and
 * commits: the run was told "Not fixed" and "no change for it succeeded".
 */
suite('CI-251 what a run really changed', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const FILE = '/p/src/page.ts';
	const FAILED = '{"success": false, "error": "Not changed: old_text was not found."}';
	const command = (line: string, exit = 0) => ({ args: { command: line }, text: JSON.stringify({ success: exit === 0, exit_code: exit }, undefined, 2) });
	const plan = () => parseIntentPlan(JSON.stringify({ items: [{ title: 'Add the branch', done_when: 'done', output: 'change' }] }), 'Q').plan;
	const fields = (decision?: string) => stripStepFields({ step_why: 'Because', step_expect: 'Done', ...(decision ? { last_result: 'met: seen', last_progress: 'half: some', last_decision: decision } : {}) }).fields;

	/** Two failed edits, then a step made by `third`. */
	function run(third: (t: IntentTracker) => void): IntentTracker {
		const t = new IntentTracker(plan(), undefined, false, true);
		t.onResult(t.onCall('anyagent_edit_file', fields(), 1, { path: FILE, old_text: 'a', new_text: 'b' }), 'failed', FAILED);
		t.onResult(t.onCall('anyagent_edit_file', fields('fix 1: wrong indent'), 2, { path: FILE, old_text: ' a', new_text: 'b' }), 'failed', FAILED);
		third(t);
		return t;
	}
	const step = (t: IntentTracker, no: number) => t.timeline.entries.find((e): e is IIntentStepEntry => e.k === 'step' && e.no === no)!;

	test('failed edits are fixed by a later command that changed the same file', () => {
		const t = run(x => x.onResult(x.onCall('anyagent_run_command', fields('fix 2: use a script'), 3, { command: 'python3 patch.py' }), 'ok', '{}', { changed: ['src/page.ts'], files: ['src/page.ts'] }));
		assert.deepStrictEqual([1, 2].map(n => [step(t, n).wrong?.failed, step(t, n).wrong?.fixedIn]), [[true, 3], [true, 3]]);
		assert.strictEqual(step(t, 1).decision?.fixedBy, 3, 'not step 2, which failed too');
		assert.strictEqual(step(t, 3).fixes?.step, 2);
		assert.strictEqual(unfixedChangesText(t.timeline), undefined);
		assert.strictEqual(t.finalReminder(), undefined);
		assert.ok(chainText(t.timeline, step(t, 1)).some(l => l.startsWith('Failed - done again in step 3')));
		t.timeline.final = buildFinalEval(t.timeline, undefined);
		assert.ok(finalEvalLines(t.timeline).every(l => l.kind !== 'wrong'));
	});

	test('a command that ended with an error, read only or changed another file fixes nothing; the line says what is known', () => {
		for (const files of [[], ['/p/src/other.ts'], ['/p/src/mypage.ts']]) {
			const t = run(x => x.onResult(x.onCall('anyagent_run_command', fields('continue: look'), 3, { command: 'python3 x.py' }), 'ok', '{}', { files }));
			assert.strictEqual(step(t, 1).wrong?.fixedIn, undefined);
			const text = unfixedChangesText(t.timeline) ?? '';
			assert.match(text, /^\*\*Not done:\*\* step 1 \(Edited page\.ts\) failed: Not changed: old_text was not found\. No later step is known to have done it\.$/);
		}
	});

	test('a later edit fixes all earlier failures of the file, and an edit the AI called wrong', () => {
		const t = run(x => x.onResult(x.onCall('anyagent_edit_file', fields('continue: again'), 3, { path: FILE, old_text: 'c', new_text: 'd' }), 'ok', '{"success":true}'));
		assert.deepStrictEqual([step(t, 1).wrong?.fixedIn, step(t, 2).wrong?.fixedIn], [3, 3]);
		// the AI says step 3 was wrong and a command changes the file later
		t.onResult(t.onCall('anyagent_read_file', fields('fix 3: wrong place'), 4, { path: FILE }), 'ok', 'x');
		assert.strictEqual(step(t, 3).wrong?.fixedIn, undefined);
		t.onResult(t.onCall('anyagent_run_command', fields('continue: go'), 5, { command: 'python3 y.py' }), 'ok', '{}', { files: [FILE] });
		assert.strictEqual(step(t, 3).wrong?.fixedIn, 5);
		assert.strictEqual(step(t, 5).wrong, undefined);
	});

	test('a good edit is not marked when a command changes the file later', () => {
		const t = new IntentTracker(plan(), undefined, false, true);
		t.onResult(t.onCall('anyagent_edit_file', fields(), 1, { path: FILE, old_text: 'a', new_text: 'b' }), 'ok', '{"success":true}');
		t.onResult(t.onCall('anyagent_run_command', fields('continue: ok'), 2, { command: 'npm run format' }), 'ok', '{}', { files: [FILE] });
		assert.strictEqual(step(t, 1).wrong, undefined);
	});

	test('a failed call is never "met", in the counts, the text and the check; also in a saved run', () => {
		const t = run(() => { });
		const e = step(t, 1);
		assert.strictEqual(e.verdict, 'met', 'the AI\'s words are kept');
		assert.strictEqual(stepVerdict(e), 'not');
		assert.deepStrictEqual([itemProgress(t.timeline, 1).met, itemProgress(t.timeline, 1).not], [0, 1]);
		assert.match(entryText(t.timeline, e), /→ not met: Failed: Not changed/);
		assert.ok(chainText(t.timeline, e).includes('Check: not met'));
		assert.strictEqual(stepVerdict({ ...e, state: 'ok' }), 'met');
		assert.strictEqual(stepVerdict({ ...e, state: 'blocked', got: 'Not run again: you already read it' }), 'met', 'a skipped repeated read did not fail');
	});

	test('evidence: a file or commit counts, a read does not, a failure is settled by the same file or command', () => {
		const ev = new RunEvidence();
		ev.record({ tool: 'anyagent_run_command', ...command('git status && ls') });
		assert.deepStrictEqual([ev.calls().succeeded, ev.calls().ran], [0, 0]);
		ev.record({ tool: 'anyagent_run_command', ...command('python3 send.py') });
		assert.deepStrictEqual([ev.calls().succeeded, ev.calls().ran], [0, 1]);
		ev.record({ tool: 'anyagent_edit_file', args: { path: FILE }, text: FAILED, failed: true });
		ev.record({ tool: 'anyagent_run_command', ...command('git commit -m x', 1) });
		assert.deepStrictEqual(ev.calls().failedNames, ['page.ts']);
		assert.strictEqual(ev.calls().failed, 2);
		ev.record({ tool: 'anyagent_run_command', ...command('python3 half.py', 1), files: [FILE] });
		assert.deepStrictEqual([ev.calls().succeeded, ev.calls().failed], [1, 2], 'an error settles nothing');
		ev.record({ tool: 'anyagent_run_command', ...command('python3 patch.py'), files: [FILE] });
		assert.strictEqual(ev.calls().failed, 1);
		ev.record({ tool: 'anyagent_run_command', ...command('git add . && git commit -m x'), commits: [{ id: '1a2b3c4', title: 'x' }] });
		assert.deepStrictEqual([ev.calls().succeeded, ev.calls().failed, ev.failures()], [3, 0, []]);
		assert.ok(ev.calls().changedNames?.includes('1a2b3c4'));
	});

	test('a claim: backed, untrue, or not possible to check', () => {
		const answer = 'All of page.ts is done and committed (4 commits).';
		const v = { done: false, missing: 'm', reason: 'r', falseClaim: answer };
		const of = (calls: Parameters<typeof confirmFalseClaim>[2]) => { const r = confirmFalseClaim(v, answer, calls); return r.ignored ? 'backed' : r.unsure ? 'unsure' : 'untrue'; };
		assert.strictEqual(of({ succeeded: 5, failed: 0 }), 'backed');
		assert.strictEqual(of({ succeeded: 0, failed: 0 }), 'untrue');
		assert.strictEqual(of({ succeeded: 0, failed: 2, ran: 0 }), 'untrue');
		assert.strictEqual(of({ succeeded: 5, failed: 1, changedNames: ['other.ts'], failedNames: ['page.ts'] }), 'untrue');
		assert.strictEqual(of({ succeeded: 5, failed: 1, changedNames: ['page.ts'], failedNames: ['other.ts'] }), 'backed');
		assert.strictEqual(of({ succeeded: 5, failed: 1 }), 'unsure');
		assert.strictEqual(of({ succeeded: 0, failed: 0, ran: 1 }), 'unsure', 'a command that worked and shows no change');
		assert.ok(unsureClaimSentence(answer).startsWith('AnyAgent could not check') && !/not done/.test(unsureClaimSentence(answer)));
		assert.match(falseClaimSentence(answer), /so it was not done\.$/);
	});

	test('the list for the check: a long run keeps its newest changes, commits and failures', () => {
		const reads = Array.from({ length: 100 }, (_, i) => commandChangeItem(i, `grep -n something_${i} src/page.ts`, '/p', 0, 'succeeded', '', true));
		const did = runActivityList([...reads, fileChangeItem(FILE, 'a', 'b', 'anyagent_edit_file', { diff: '', added: 1, removed: 1 }, 'src/page.ts')!, commandChangeItem(101, 'git commit -m x', '/p', 0, 'succeeded', effectText([], [{ id: '1a2b3c4', title: 'Add the branch' }]))], ['anyagent_run_command ×101'], ['anyagent_edit_file: no']);
		assert.ok(did.length <= DID_MAX_CHARS, String(did.length));
		assert.match(did, /^1\. Command \(exit code 0\): commit 1a2b3c4 "Add the branch"\n2\. Changed file src\/page\.ts\n3\. FAILED \(nothing changed\): anyagent_edit_file: no/);
		assert.match(did, /Not listed: 100 commands that only read/);
		assert.match(runActivityList([commandChangeItem(1, 'x', '/p', 0, 'succeeded', 'changed a.ts')], []), /^1\. Ran command: x \(exit code 0; changed a\.ts\)$/);
	});

	test('what git says: files (with spaces, renamed), the commit, and new commits only', () => {
		const h = (n: number) => String(n).repeat(40);
		const s = parseGitState([`# branch.oid ${h(1)}`, '# branch.head main', `1 .M N... 100644 100644 100644 ${h(2)} ${h(2)} src/a b.ts`, `2 R. N... 100755 100755 100755 ${h(2)} ${h(2)} R100 new.ts`, 'old.ts', `2 C. N... 100644 100644 100644 ${h(2)} ${h(2)} C100 copy.ts`, 'same.ts', `1 .D N... 120000 120000 000000 ${h(2)} ${h(2)} link`, '? note.txt', '? my lib/', ''].join('\0'));
		assert.strictEqual(s?.head, h(1));
		assert.deepStrictEqual([...s!.files], [['src/a b.ts', { isNew: false }], ['new.ts', { isNew: false, was: 'program' }], ['old.ts', { isNew: false, was: 'program' }], ['copy.ts', { isNew: false }], ['link', { isNew: false, was: 'link' }], ['note.txt', { isNew: true }], ['my lib', { isNew: true }]]);
		assert.strictEqual(parseGitState('fatal: no'), undefined);
		const log = [[h(4), '4444444', 'commit: Two', 'Two'], [h(3), '3333333', 'checkout: moving from a to b', 'Old'], [h(2), '2222222', 'commit (amend): One', 'One'], [h(1), '1111111', 'commit: Zero', 'Zero']].map(l => l.join('\t')).join('\n');
		assert.deepStrictEqual(newCommits(log, h(1)), [{ id: '2222222', title: 'One' }, { id: '4444444', title: 'Two' }]);
		assert.deepStrictEqual(newCommits(log, h(4)), []);
		assert.ok(isSameFile('/p/src/a.ts', 'src/a.ts') && isSameFile('C:\\p\\a.ts', 'a.ts') && !isSameFile('/p/src/ba.ts', 'a.ts'));
	});
});
