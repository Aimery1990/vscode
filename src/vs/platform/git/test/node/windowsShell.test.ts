/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { windowsTreeKillArgs } from '../../node/processCommandRunner.js';
import { findShellExecutable, shellCandidates, shellNotFoundMessage, windowsBashCandidates } from '../../node/shellCommandRunner.js';

suite('CI-180 shell component on Windows (Git Bash) and macOS', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const winEnv = {
		Path: 'C:\\Windows\\system32;C:\\Windows;C:\\Program Files\\Git\\cmd;C:\\Users\\A\\AppData\\Local\\Programs\\Python\\Python312\\',
		ProgramFiles: 'C:\\Program Files',
		'ProgramFiles(x86)': 'C:\\Program Files (x86)',
		LOCALAPPDATA: 'C:\\Users\\A\\AppData\\Local'
	};

	test('Windows: bash / sh come from Git for Windows, never from System32 (WSL)', () => {
		const list = windowsBashCandidates(winEnv);
		assert.strictEqual(list[0], 'C:\\Program Files\\Git\\bin\\bash.exe');
		assert.ok(list.includes('C:\\Program Files (x86)\\Git\\bin\\bash.exe'));
		assert.ok(list.includes('C:\\Users\\A\\AppData\\Local\\Programs\\Git\\bin\\bash.exe'));
		assert.ok(list.every(p => !/system32/i.test(p)));
		assert.strictEqual(new Set(list).size, list.length);
		// git's mingw64\bin or usr\bin on PATH also lead to <Git>\bin\bash.exe
		assert.strictEqual(windowsBashCandidates({ PATH: 'D:\\Tools\\Git\\mingw64\\bin' })[0], 'D:\\Tools\\Git\\bin\\bash.exe');
		assert.strictEqual(windowsBashCandidates({ PATH: 'D:\\Tools\\Git\\usr\\bin' })[0], 'D:\\Tools\\Git\\bin\\bash.exe');
		assert.deepStrictEqual(shellCandidates('zsh', 'win32', winEnv), []);
		assert.deepStrictEqual(shellCandidates('sh', 'win32', winEnv), shellCandidates('bash', 'win32', winEnv));
	});

	test('Windows: found bash is used; none found gives a plain message', () => {
		const exists = (p: string) => p === 'C:\\Program Files\\Git\\bin\\bash.exe';
		assert.strictEqual(findShellExecutable('bash', 'win32', winEnv, exists), 'C:\\Program Files\\Git\\bin\\bash.exe');
		assert.strictEqual(findShellExecutable('bash', 'win32', winEnv, () => false), undefined);
		assert.strictEqual(findShellExecutable('zsh', 'win32', winEnv, () => true), undefined);
		assert.match(shellNotFoundMessage('bash', 'win32'), /Install Git for Windows/);
		assert.match(shellNotFoundMessage('zsh', 'win32'), /zsh is not available on Windows/);
	});

	test('macOS / Linux: well-known locations, else the name for a PATH lookup (as before)', () => {
		assert.strictEqual(findShellExecutable('zsh', 'darwin', {}, p => p === '/bin/zsh'), '/bin/zsh');
		assert.strictEqual(findShellExecutable('bash', 'linux', {}, p => p === '/usr/bin/bash'), '/usr/bin/bash');
		assert.strictEqual(findShellExecutable('bash', 'darwin', {}, () => false), 'bash');
		assert.strictEqual(shellNotFoundMessage('zsh', 'darwin'), 'zsh was not found on this computer. Pick another shell.');
	});

	test('Windows stop: taskkill ends the process tree', () => {
		assert.deepStrictEqual(windowsTreeKillArgs(4242), ['/pid', '4242', '/T', '/F']);
	});
});
