/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { restoreCardRunMarks, savedCardRun, sshRunStatus } from '../../common/cardRunMarks.js';

suite('CI-66 card run marks are rebuilt from what is saved', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const T = (iso: string) => Date.parse(iso);
	const git = (ok: boolean, at: string) => JSON.stringify({ gitLastResult: { ok, exitCode: ok ? 0 : 1, durationMs: 12, executedAt: at, stdout: '', stderr: '', command: 'git status', gitCommand: 'status', repoPath: '/r', branch: 'main', commit: 'abc' } });

	test('saved last results by component type', () => {
		assert.deepStrictEqual(savedCardRun('python', { exitCode: 0, durationMs: 9, lastExecuted: '2026-12-01T08:00:00.000Z' }), { ok: true, at: T('2026-12-01T08:00:00.000Z'), durationMs: 9 });
		assert.strictEqual(savedCardRun('python', { exitCode: 1, lastExecuted: '2026-12-01T08:00:00.000Z' })?.ok, false);
		assert.strictEqual(savedCardRun('python', { code: 'x' }), undefined);
		assert.deepStrictEqual(savedCardRun('git', git(true, '2026-12-01T08:00:00.000Z')), { ok: true, at: T('2026-12-01T08:00:00.000Z'), durationMs: 12, error: undefined });
		assert.strictEqual(savedCardRun('shell', { shellLastResult: { ok: false, exitCode: 3, durationMs: 4, executedAt: '2026-12-01T08:00:00.000Z' } })?.ok, false);
		assert.strictEqual(savedCardRun('ssh', { exitCode: 0, durationMs: 5, sshLastExecuted: '2026-12-01T08:00:00.000Z' })?.ok, true);
		assert.strictEqual(savedCardRun('ssh', { exitCode: 255, sshLastError: 'refused', sshLastExecuted: '2026-12-01T08:00:00.000Z' })?.ok, false);
		// an SSH value from before CI-109 (local time, no exit code): no mark from it
		assert.strictEqual(savedCardRun('ssh', { durationMs: 5, sshLastExecuted: '3:04:05 AM' }), undefined);
		assert.strictEqual(savedCardRun('check', { checkLastResult: { passed: true, actual: 'a', expected: 'b', at: '2026-12-01T08:00:00.000Z' } })?.ok, true);
		assert.strictEqual(savedCardRun('http_request', { httpResponseStatus: 404, httpLastExecutionTime: '2026-12-01T08:00:00.000Z' })?.ok, false);
		assert.strictEqual(savedCardRun('prompt', { output: 'x' }), undefined);
	});

	test('the cause: on reopen the git card gets its Done mark back from the last run (no in-memory step results needed)', () => {
		const cards = [{ id: 'status_check', label: 'Status Check', type: 'git', value: git(true, '2026-12-01T08:00:00.000Z') }];
		// no history steps (e.g. history off): the saved result alone restores the mark
		const marks = restoreCardRunMarks(cards, { at: T('2026-12-01T08:00:01.000Z') });
		assert.strictEqual(marks.length, 1);
		assert.strictEqual(marks[0].saved?.ok, true);
	});

	test('the last run\'s step wins unless the card ran alone afterwards', () => {
		const runEnd = T('2026-12-01T08:00:05.000Z');
		const step = { fieldId: 'py', fieldLabel: 'Py', status: 'success' as const, durationMs: 50 };
		const ignored = { fieldLabel: 'Sh', status: 'success' as const, failureIgnored: true };
		const cards = [
			{ id: 'py', label: 'Py', type: 'python', value: { exitCode: 0, lastExecuted: '2026-12-01T08:00:03.000Z' } },
			{ id: 'sh', label: 'Sh', type: 'shell', value: { shellLastResult: { ok: false, exitCode: 3, executedAt: '2026-12-01T08:00:02.000Z' } } },
			{ id: 'note', label: 'Note', type: 'textarea', value: 'x' }
		];
		let marks = restoreCardRunMarks(cards, { at: runEnd, steps: [step, ignored] });
		assert.deepStrictEqual(marks.map(m => [m.card.label, m.step ? 'step' : 'saved']), [['Py', 'step'], ['Sh', 'step']]);
		assert.strictEqual(marks[1].step, ignored); // "Failed (ignored)" is kept, not turned into a plain failure
		// Python run alone (exit 1) a minute after the ticket run: the card's own newer result wins (CI-68 record)
		cards[0] = { ...cards[0], value: { exitCode: 1, lastExecuted: '2026-12-01T08:01:05.000Z' } };
		marks = restoreCardRunMarks(cards, { at: runEnd, steps: [step, ignored] });
		assert.strictEqual(marks[0].saved?.ok, false);
		assert.strictEqual(marks[0].step, undefined);
	});

	test('SSH status badge text from the latest run', () => {
		assert.deepStrictEqual(sshRunStatus({ exitCode: 0, durationMs: 400 }), { text: 'Exit code: 0 (0.4 s)', ok: true });
		assert.deepStrictEqual(sshRunStatus({ exitCode: 2, durationMs: 400 }), { text: 'Exit code: 2 (0.4 s)', ok: false });
		assert.deepStrictEqual(sshRunStatus({ error: 'Permission denied', durationMs: 400 }), { text: 'Failed (0.4 s)', ok: false });
		assert.deepStrictEqual(sshRunStatus({ durationMs: 400 }), { text: '0.4 s', ok: true });
		assert.strictEqual(sshRunStatus({}), undefined);
	});
});
