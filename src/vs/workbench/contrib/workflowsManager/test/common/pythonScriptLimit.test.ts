/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	judgePythonScriptEnd, PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS, PYTHON_SCRIPT_TIMEOUT_EXIT_CODE, PYTHON_SCRIPT_TIMEOUT_MS, pythonScriptTimeoutError,
	pythonScriptTimeoutMs
} from '../../common/pythonScriptLimit.js';

suite('pythonScriptLimit', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('limits: 60 s, 600 s for scripts calling the host', () => {
		assert.strictEqual(PYTHON_SCRIPT_TIMEOUT_MS, 60_000);
		assert.strictEqual(pythonScriptTimeoutMs(false), PYTHON_SCRIPT_TIMEOUT_MS);
		assert.strictEqual(pythonScriptTimeoutMs(true), PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS);
	});

	test('a script that ends by itself is judged by its exit code and keeps its result', () => {
		assert.deepStrictEqual(judgePythonScriptEnd(0, false, 60_000), { success: true, exitCode: 0, keepResult: true });
		assert.deepStrictEqual(judgePythonScriptEnd(1, false, 60_000), { success: false, exitCode: 1, keepResult: true });
	});

	test('a script stopped at the time limit fails with a clear error, even though the recorded exit code is still 0', () => {
		const end = judgePythonScriptEnd(0, true, 60_000);
		assert.strictEqual(end.success, false);
		assert.strictEqual(end.exitCode, PYTHON_SCRIPT_TIMEOUT_EXIT_CODE);
		assert.strictEqual(end.keepResult, false);
		assert.strictEqual(end.error, 'Python script did not finish within 60 s and was stopped (time limit 60 s)');
		assert.strictEqual(pythonScriptTimeoutError(600_000), 'Python script did not finish within 600 s and was stopped (time limit 600 s)');
	});
});
