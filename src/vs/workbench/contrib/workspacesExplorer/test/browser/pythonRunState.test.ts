/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyPythonExitBadge, pythonExitBadge, pythonRunForSave, pythonRunStatus, readPythonRunInfo } from '../../browser/pythonRunState.js';

suite('CI-68 Python card: exit code badge follows the latest run', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the badge element is updated IN PLACE: exit 1 then exit 0 shows "Exit code: 0" (green), not the old exit 1', () => {
		// the cause: the badge was drawn once by the page render and a single-card run never touched it
		const badge = mainWindow.document.createElement('span');
		applyPythonExitBadge(badge, undefined);
		assert.strictEqual(badge.style.display, 'none');
		assert.strictEqual(badge.textContent, '');

		applyPythonExitBadge(badge, 1);
		assert.strictEqual(badge.textContent, 'Exit code: 1');
		assert.strictEqual(badge.style.display, '');
		assert.ok(badge.classList.contains('python-exit-badge-failed'));
		assert.strictEqual(badge.getAttribute('data-exit-code'), '1');

		applyPythonExitBadge(badge, 0);
		assert.strictEqual(badge.textContent, 'Exit code: 0');
		assert.ok(badge.classList.contains('python-exit-badge-ok'));
		assert.ok(!badge.classList.contains('python-exit-badge-failed'));
		assert.strictEqual(badge.getAttribute('data-exit-code'), '0');

		// Clear: no run, no badge
		applyPythonExitBadge(badge, undefined);
		assert.strictEqual(badge.style.display, 'none');
		assert.strictEqual(badge.getAttribute('data-exit-code'), null);
	});

	test('badge text / colour from the exit code', () => {
		assert.strictEqual(pythonExitBadge(undefined), undefined);
		assert.deepStrictEqual(pythonExitBadge(0), { text: 'Exit code: 0', ok: true });
		assert.deepStrictEqual(pythonExitBadge(1), { text: 'Exit code: 1', ok: false });
		assert.deepStrictEqual(pythonExitBadge(124), { text: 'Exit code: 124', ok: false });
	});

	test('the stored value (object or JSON text) gives the latest run', () => {
		assert.deepStrictEqual(readPythonRunInfo({ code: 'x', exitCode: 0, durationMs: 12, lastExecuted: '2026-12-01T07:49:07.103Z' }), { exitCode: 0, durationMs: 12, lastExecuted: '2026-12-01T07:49:07.103Z' });
		assert.deepStrictEqual(readPythonRunInfo('{"exitCode":"1","durationMs":5,"lastExecuted":"2026-12-01T07:49:05Z"}'), { exitCode: 1, durationMs: 5, lastExecuted: '2026-12-01T07:49:05Z' });
		// never run / cleared / legacy plain code
		assert.deepStrictEqual(readPythonRunInfo({ code: 'x', output: '', lastExecuted: '' }), {});
		assert.deepStrictEqual(readPythonRunInfo('print(1)'), {});
		assert.deepStrictEqual(readPythonRunInfo(undefined), {});
		assert.deepStrictEqual(readPythonRunInfo({ exitCode: null }), {});
	});

	test('a save without a run keeps the latest run; a run replaces it; Clear removes it', () => {
		const now = new Date('2026-12-01T08:00:00.000Z');
		const failed = { exitCode: 1, durationMs: 992, lastExecuted: '2026-12-01T07:49:05.350Z' };
		// before CI-68 Save Code / a code edit stored exitCode undefined and lastExecuted = the save time
		assert.deepStrictEqual(pythonRunForSave(failed, {}, now), failed);
		assert.deepStrictEqual(pythonRunForSave(failed, { output: 'kept logs' }, now), failed);
		assert.deepStrictEqual(pythonRunForSave(failed, { exitCode: 0, durationMs: 984, output: 'ok' }, now), { exitCode: 0, durationMs: 984, lastExecuted: '2026-12-01T08:00:00.000Z' });
		assert.deepStrictEqual(pythonRunForSave(failed, { output: '' }, now), {});
		assert.deepStrictEqual(pythonRunForSave({}, {}, now), {});
	});

	test('status pill on render / reopen agrees with the badge', () => {
		assert.deepStrictEqual(pythonRunStatus({}), { text: 'Ready to execute', tone: 'neutral' });
		assert.deepStrictEqual(pythonRunStatus({ exitCode: 0, durationMs: 990, lastExecuted: '2026-12-01T07:49:07.103Z' }), { text: 'Executed: 2026-12-01T07:49 (990ms, exit 0)', tone: 'ok' });
		assert.deepStrictEqual(pythonRunStatus({ exitCode: 1, durationMs: 992, lastExecuted: '2026-12-01T07:49:05.350Z' }), { text: 'Failed: 2026-12-01T07:49 (992ms, exit 1)', tone: 'failed' });
		// older values without an exit code keep the old text
		assert.deepStrictEqual(pythonRunStatus({ durationMs: 7, lastExecuted: '2026-12-01T07:49:05.350Z' }), { text: 'Executed: 2026-12-01T07:49 (7ms)', tone: 'neutral' });
	});
});
