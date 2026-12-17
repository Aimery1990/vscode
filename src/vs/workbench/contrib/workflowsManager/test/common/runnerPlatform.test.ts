/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { chainRunnerCommands, defaultPythonCommand, kernelCommandLine, normalizePythonCommand, pathBaseName, runnerCommandName, runnerCommandWithSentinel, runnerSentinelRegex, runnerTempDir, runnerTerminalShell, sshCardUnsupportedReason, stepFinishedEcho, venvActivationPrefix, venvBinFolder, venvPythonFile } from '../../common/runnerPlatform.js';

suite('CI-180 runner platform (Windows / macOS command lines)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('macOS / Linux keep the command lines they had before', () => {
		assert.strictEqual(defaultPythonCommand('posix'), 'python3');
		assert.strictEqual(normalizePythonCommand('posix', 'python3'), 'python3');
		assert.strictEqual(venvBinFolder('posix'), 'bin');
		assert.strictEqual(venvPythonFile('posix'), 'python');
		assert.strictEqual(runnerTempDir('posix', { TMPDIR: '/var/folders/x/T/' }), '/tmp');
		assert.strictEqual(runnerTerminalShell('posix'), undefined);
		assert.strictEqual(venvActivationPrefix('posix', '/w/.venv', '/w/.venv/bin'), 'export VIRTUAL_ENV="/w/.venv"; export PATH="/w/.venv/bin:$PATH"; unset PYTHONHOME; ');
		assert.strictEqual(runnerCommandWithSentinel('posix', 'python3 "/tmp/a.py" > "/tmp/a.log" 2>&1', '___S___'), 'python3 "/tmp/a.py" > "/tmp/a.log" 2>&1; echo "___S___:$?"');
		assert.strictEqual(runnerCommandWithSentinel('posix', 'py --version', '___S___', 'P; '), 'P; py --version; echo "___S___:$?"');
		assert.strictEqual(kernelCommandLine('posix', '"python3" "k.py"'), 'exec "python3" "k.py"');
		assert.strictEqual(stepFinishedEcho('posix', 2, '"/tmp/l.log"', true), 'echo "[\u2713 Step 2 finished with exit code 0]\n" >> "/tmp/l.log"');
		assert.strictEqual(stepFinishedEcho('posix', 1, '"/tmp/l.log"', false), 'echo "[\u2713 Step 1 finished with exit code 0]" >> "/tmp/l.log"');
		assert.strictEqual(sshCardUnsupportedReason('posix'), undefined);
	});

	test('Windows: python, Scripts\\python.exe, TEMP, cmd.exe with delayed expansion', () => {
		assert.strictEqual(defaultPythonCommand('win32'), 'python');
		assert.strictEqual(normalizePythonCommand('win32', 'python3'), 'python');
		assert.strictEqual(normalizePythonCommand('win32', 'py'), 'py');
		assert.strictEqual(venvBinFolder('win32'), 'Scripts');
		assert.strictEqual(venvPythonFile('win32'), 'python.exe');
		assert.strictEqual(runnerTempDir('win32', { TEMP: 'C:\\Users\\A\\AppData\\Local\\Temp\\' }), 'C:\\Users\\A\\AppData\\Local\\Temp');
		assert.strictEqual(runnerTempDir('win32', { TMP: 'D:\\t' }), 'D:\\t');
		assert.strictEqual(runnerTempDir('win32', { USERPROFILE: 'C:\\Users\\A' }), 'C:\\Users\\A\\AppData\\Local\\Temp');
		assert.strictEqual(runnerTempDir('win32', {}), 'C:\\Windows\\Temp');
		const shell = runnerTerminalShell('win32')!;
		assert.strictEqual(shell.executable, 'cmd.exe');
		assert.deepStrictEqual(shell.args, ['/d', '/v:on']);
		assert.strictEqual(shell.env['PYTHONUTF8'], '1');
		assert.strictEqual(venvActivationPrefix('win32', 'C:\\w\\.venv', 'C:\\w\\.venv\\Scripts'), 'set "VIRTUAL_ENV=C:\\w\\.venv" & set "PATH=C:\\w\\.venv\\Scripts;%PATH%" & set "PYTHONHOME=" & ');
		const line = runnerCommandWithSentinel('win32', chainRunnerCommands(['python -u "a.py" >> "l.log" 2>&1', 'echo done >> "l.log"']), '___S___');
		assert.strictEqual(line, 'python -u "a.py" >> "l.log" 2>&1 && echo done >> "l.log" & echo ___S___:!errorlevel!');
		assert.ok(!line.includes('\n'), 'cmd.exe runs one line');
		assert.strictEqual(kernelCommandLine('win32', '"python" "k.py"'), '"python" "k.py" & exit !errorlevel!');
		assert.strictEqual(stepFinishedEcho('win32', 3, '"l.log"', true), 'echo [OK Step 3 finished with exit code 0] >> "l.log"');
		assert.match(sshCardUnsupportedReason('win32')!, /do not run on Windows yet/);
	});

	test('sentinel: the typed line never matches, the printed exit code does (also negative)', () => {
		const re = runnerSentinelRegex('___PY_1___');
		assert.strictEqual(re.exec('echo "___PY_1___:$?"'), null);
		assert.strictEqual(re.exec('echo ___PY_1___:!errorlevel!'), null);
		assert.strictEqual(re.exec('\r\n___PY_1___:0\r\n')![1], '0');
		assert.strictEqual(re.exec('___PY_1___:-1073741819')![1], '-1073741819');
	});

	test('command names and base names', () => {
		assert.strictEqual(runnerCommandName('python3'), 'python3');
		assert.strictEqual(runnerCommandName('C:\\Program Files\\Python312\\python.exe'), '"C:\\Program Files\\Python312\\python.exe"');
		assert.strictEqual(pathBaseName('/usr/bin/python3'), 'python3');
		assert.strictEqual(pathBaseName('C:\\Py\\python.exe'), 'python.exe');
		assert.strictEqual(pathBaseName('python'), 'python');
		assert.strictEqual(pathBaseName(''), '');
	});
});
