/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	describePythonTimeLimit, judgePythonScriptEnd, parsePythonTimeLimitSec, pickPythonTimeLimitSetting, PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS,
	PYTHON_SCRIPT_TIMEOUT_EXIT_CODE, PYTHON_SCRIPT_TIMEOUT_MS, PYTHON_TIME_LIMIT_KEY, PYTHON_TIME_LIMIT_LABEL, PYTHON_TIME_LIMIT_NO_LIMIT,
	PYTHON_TIME_LIMIT_NO_LIMIT_LABEL, pythonScriptNeedsHostRpc, pythonScriptTimeoutError, pythonScriptTimeoutMs, pythonTimeLimitMs, resolvePythonTimeLimit
} from '../../common/pythonScriptLimit.js';

suite('pythonScriptLimit', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('default limits: 120 s, 600 s for scripts calling the host', () => {
		assert.strictEqual(PYTHON_SCRIPT_TIMEOUT_MS, 120_000);
		assert.strictEqual(PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS, 600_000);
		assert.strictEqual(pythonScriptTimeoutMs(false), PYTHON_SCRIPT_TIMEOUT_MS);
		assert.strictEqual(pythonScriptTimeoutMs(true), PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS);
		assert.strictEqual(pythonScriptNeedsHostRpc('OUTPUT = RUN_TICKETS(["A-1"])'), true);
		assert.strictEqual(pythonScriptNeedsHostRpc('x = get_ticket ("A-1")'), true);
		// CI-136: GET_TICKETS and GET_PRIMITIVES_CATALOG ask the app too
		assert.strictEqual(pythonScriptNeedsHostRpc('rows = GET_TICKETS(status="Todo")'), true);
		assert.strictEqual(pythonScriptNeedsHostRpc('c = GET_PRIMITIVES_CATALOG()'), true);
		assert.strictEqual(pythonScriptNeedsHostRpc('import time\ntime.sleep(10)'), false);
		assert.strictEqual(pythonScriptNeedsHostRpc(undefined), false);
	});

	test('storage key and UI name of the setting', () => {
		assert.strictEqual(PYTHON_TIME_LIMIT_KEY, 'pythonTimeoutSec');
		assert.strictEqual(PYTHON_TIME_LIMIT_LABEL, 'Time limit');
		assert.strictEqual(PYTHON_TIME_LIMIT_NO_LIMIT, 0);
		assert.strictEqual(PYTHON_TIME_LIMIT_NO_LIMIT_LABEL, 'No limit');
	});

	test('a "Time limit" value: empty, any positive number of seconds (no upper bound), 0 = no limit, or an error', () => {
		assert.deepStrictEqual(parsePythonTimeLimitSec(undefined), {});
		assert.deepStrictEqual(parsePythonTimeLimitSec(''), {});
		assert.deepStrictEqual(parsePythonTimeLimitSec('  '), {});
		assert.deepStrictEqual(parsePythonTimeLimitSec(null), {});
		assert.deepStrictEqual(parsePythonTimeLimitSec(300), { seconds: 300 });
		assert.deepStrictEqual(parsePythonTimeLimitSec(' 300 '), { seconds: 300 });
		assert.deepStrictEqual(parsePythonTimeLimitSec(5), { seconds: 5 });
		assert.deepStrictEqual(parsePythonTimeLimitSec(1.5), { seconds: 1.5 });
		assert.deepStrictEqual(parsePythonTimeLimitSec(36_000), { seconds: 36_000 }, '10 hours: the user decides');
		assert.deepStrictEqual(parsePythonTimeLimitSec(0), { seconds: 0 });
		assert.deepStrictEqual(parsePythonTimeLimitSec('0'), { seconds: 0 });
		assert.deepStrictEqual(parsePythonTimeLimitSec(-1), { error: '"Time limit" must be a positive number of seconds, or 0 for "No limit" (got \'-1\').' });
		assert.ok(parsePythonTimeLimitSec('abc').error);
		assert.ok(parsePythonTimeLimitSec('Infinity').error);
	});

	test('the ticket\'s own value wins over the template\'s; empty falls back', () => {
		assert.strictEqual(pickPythonTimeLimitSetting(120, 300), 120);
		assert.strictEqual(pickPythonTimeLimitSetting('', 300), 300);
		assert.strictEqual(pickPythonTimeLimitSetting(undefined, '300'), '300');
		assert.strictEqual(pickPythonTimeLimitSetting(undefined, ''), undefined);
		assert.strictEqual(pickPythonTimeLimitSetting(null, undefined), undefined);
	});

	test('effective limit and its text: card, template, default', () => {
		assert.deepStrictEqual(resolvePythonTimeLimit(undefined, undefined, false), { seconds: 120, source: 'default' });
		assert.deepStrictEqual(resolvePythonTimeLimit('', '', true), { seconds: 600, source: 'default' });
		assert.deepStrictEqual(resolvePythonTimeLimit(undefined, 300, false), { seconds: 300, source: 'template' });
		assert.deepStrictEqual(resolvePythonTimeLimit('120', 300, true), { seconds: 120, source: 'card' });
		assert.strictEqual(describePythonTimeLimit(resolvePythonTimeLimit(undefined, undefined, false)), 'Time limit: 120 s (default)');
		assert.strictEqual(describePythonTimeLimit(resolvePythonTimeLimit(undefined, undefined, true)), 'Time limit: 600 s (default)');
		assert.strictEqual(describePythonTimeLimit(resolvePythonTimeLimit(undefined, 300, false)), 'Time limit: 300 s (template)');
		assert.strictEqual(describePythonTimeLimit(resolvePythonTimeLimit(300, undefined, false)), 'Time limit: 300 s');
		assert.strictEqual(pythonTimeLimitMs(resolvePythonTimeLimit(300, undefined, false)), 300_000);
	});

	test('"No limit" (0): no timer; a ticket can lift or set a limit over the template', () => {
		const none = resolvePythonTimeLimit(0, 300, false);
		assert.deepStrictEqual(none, { seconds: 0, source: 'card' });
		assert.strictEqual(pythonTimeLimitMs(none), undefined);
		assert.strictEqual(describePythonTimeLimit(none), 'Time limit: No limit; runs until it ends or you press Stop');
		assert.strictEqual(describePythonTimeLimit(resolvePythonTimeLimit('', 0, false)), 'Time limit: No limit (template); runs until it ends or you press Stop');
		assert.deepStrictEqual(resolvePythonTimeLimit(45, 0, false), { seconds: 45, source: 'card' });
	});

	test('an invalid applicable value is an error (the run does not start); the default is kept as seconds', () => {
		const bad = resolvePythonTimeLimit(-5, 300, false);
		assert.strictEqual(bad.source, 'card');
		assert.strictEqual(bad.seconds, 120);
		assert.strictEqual(bad.error, '"Time limit" must be a positive number of seconds, or 0 for "No limit" (got \'-5\').');
		assert.strictEqual(describePythonTimeLimit(bad), 'Time limit: invalid (use a positive number of seconds, or No limit)');
		assert.ok(resolvePythonTimeLimit(undefined, 'ten', false).error);
		assert.ok(!resolvePythonTimeLimit(undefined, 99999, false).error, 'no upper bound');
	});

	test('a script that ends by itself is judged by its exit code and keeps its result', () => {
		assert.deepStrictEqual(judgePythonScriptEnd(0, false, 60_000), { success: true, exitCode: 0, keepResult: true });
		assert.deepStrictEqual(judgePythonScriptEnd(1, false, 60_000), { success: false, exitCode: 1, keepResult: true });
	});

	test('a script stopped at the time limit fails with an error naming the limit and the setting', () => {
		const end = judgePythonScriptEnd(0, true, 300_000);
		assert.strictEqual(end.success, false);
		assert.strictEqual(end.exitCode, PYTHON_SCRIPT_TIMEOUT_EXIT_CODE);
		assert.strictEqual(end.keepResult, false);
		assert.strictEqual(end.error, 'Python script did not finish within 300 s and was stopped. Change "Time limit" on this card to allow more time.');
		assert.strictEqual(pythonScriptTimeoutError(60_000), 'Python script did not finish within 60 s and was stopped. Change "Time limit" on this card to allow more time.');
	});
});
