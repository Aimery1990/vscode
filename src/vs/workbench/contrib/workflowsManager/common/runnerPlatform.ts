/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-180: the platform parts of the hidden "runner" terminals that start Python (Python cards, the workflow kernel,
 * venv creation, the interpreter test, SQLite / SSH helpers). Pure functions: the platform is passed in, so every
 * branch is unit tested on any machine.
 *
 * macOS / Linux keep exactly the command lines they had before: the user's default shell, `cmd; echo "S:$?"`.
 * Windows gets its own: the hidden terminal is always `cmd.exe /d /v:on` (not the user's default PowerShell, whose
 * syntax differs), commands are chained with `&&`, and the exit code is printed with delayed expansion
 * (`echo S:!errorlevel!`), so it is read after the command ran (a plain `%errorlevel%` is expanded too early).
 */

import { isWindows } from '../../../../base/common/platform.js';

/** `win32` for Windows, `posix` for macOS and Linux. */
export type RunnerPlatform = 'win32' | 'posix';

export function runnerPlatformOf(isWindows: boolean): RunnerPlatform {
	return isWindows ? 'win32' : 'posix';
}

/**
 * The Python command used when nothing else is set. Windows has no `python3` command by default (it can even be the
 * Microsoft Store placeholder that opens the Store), the python.org installer and venvs provide `python`.
 */
export function defaultPythonCommand(platform: RunnerPlatform): string {
	return platform === 'win32' ? 'python' : 'python3';
}

/** {@link defaultPythonCommand} of the computer the app runs on (for labels and fallbacks in the editors). */
export const LOCAL_DEFAULT_PYTHON_COMMAND = defaultPythonCommand(runnerPlatformOf(isWindows));

/** A bare `python3` command (as saved in templates made on a Mac) becomes `python` on Windows; anything else is kept. */
export function normalizePythonCommand(platform: RunnerPlatform, command: string): string {
	return platform === 'win32' && command.trim() === 'python3' ? 'python' : command;
}

/** Folder of the executables inside a virtual environment. */
export function venvBinFolder(platform: RunnerPlatform): string {
	return platform === 'win32' ? 'Scripts' : 'bin';
}

/** File name of the Python executable inside {@link venvBinFolder}. */
export function venvPythonFile(platform: RunnerPlatform): string {
	return platform === 'win32' ? 'python.exe' : 'python';
}

/**
 * Folder for the short-lived helper files of a run (scripts, logs, result JSON). macOS / Linux: `/tmp` as before.
 * Windows: the user's TEMP folder (TEMP, then TMP, then `<home>\AppData\Local\Temp`).
 */
export function runnerTempDir(platform: RunnerPlatform, env: Readonly<Record<string, string | undefined>>): string {
	if (platform !== 'win32') {
		return '/tmp';
	}
	const fromEnv = (env['TEMP'] || env['TMP'] || '').trim();
	if (fromEnv) {
		return fromEnv.replace(/[\\/]+$/, '');
	}
	const home = (env['USERPROFILE'] || '').trim().replace(/[\\/]+$/, '');
	return home ? `${home}\\AppData\\Local\\Temp` : 'C:\\Windows\\Temp';
}

/**
 * Shell of a hidden runner terminal: undefined keeps the user's default shell (macOS / Linux). On Windows also
 * PYTHONUTF8=1, so Python reads and writes files and its output as UTF-8 (not the old Windows code page, which
 * cannot hold e.g. Chinese text and makes `print` fail when the output goes to a log file).
 */
export function runnerTerminalShell(platform: RunnerPlatform): { readonly executable: string; readonly args: string[]; readonly env: Record<string, string> } | undefined {
	return platform === 'win32' ? { executable: 'cmd.exe', args: ['/d', '/v:on'], env: { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } } : undefined;
}

/** Puts a path or command in double quotes (paths may contain spaces). */
export function quoteRunnerArg(value: string): string {
	return `"${value}"`;
}

/** The command (Python path or name) as typed: quoted only when it contains a space, as before. */
export function runnerCommandName(command: string): string {
	return command.includes(' ') ? quoteRunnerArg(command) : command;
}

/** Sets VIRTUAL_ENV, puts the venv's bin folder first on PATH and clears PYTHONHOME; ends with the separator. */
export function venvActivationPrefix(platform: RunnerPlatform, venvRoot: string, binDir: string): string {
	if (platform === 'win32') {
		// `&` (not `&&`): clearing an unset variable may set errorlevel 1, which must not stop the run
		return `set "VIRTUAL_ENV=${venvRoot}" & set "PATH=${binDir};%PATH%" & set "PYTHONHOME=" & `;
	}
	return `export VIRTUAL_ENV="${venvRoot}"; export PATH="${binDir}:$PATH"; unset PYTHONHOME; `;
}

/** Joins commands so that each runs only when the one before succeeded. */
export function chainRunnerCommands(commands: readonly string[]): string {
	return commands.join(' && ');
}

/** `<prefix><command>` followed by the line that prints `<sentinel>:<exit code>` when it is done. */
export function runnerCommandWithSentinel(platform: RunnerPlatform, command: string, sentinel: string, prefix = ''): string {
	return platform === 'win32'
		? `${prefix}${command} & echo ${sentinel}:!errorlevel!`
		: `${prefix}${command}; echo "${sentinel}:$?"`;
}

/** Matches the printed `<sentinel>:<exit code>` (Windows exit codes can be negative). Group 1 is the code. */
export function runnerSentinelRegex(sentinel: string): RegExp {
	return new RegExp(`${sentinel}:(-?\\d+)`);
}

/**
 * The Python workflow kernel's command line. macOS / Linux: `exec` replaces the shell, so the terminal ends (and
 * reports the exit code) when Python ends. Windows: `cmd` exits with Python's exit code right after it.
 */
export function kernelCommandLine(platform: RunnerPlatform, quotedCommand: string): string {
	return platform === 'win32' ? `${quotedCommand} & exit !errorlevel!` : `exec ${quotedCommand}`;
}

/** Line that writes a "step finished" note to the log (cmd's echo cannot take a line break; `✓` is not ASCII). */
export function stepFinishedEcho(platform: RunnerPlatform, step: number, quotedLog: string, trailingBlankLine: boolean): string {
	return platform === 'win32'
		? `echo [OK Step ${step} finished with exit code 0] >> ${quotedLog}`
		: `echo "[✓ Step ${step} finished with exit code 0]${trailingBlankLine ? '\n' : ''}" >> ${quotedLog}`;
}

/** Last part of a file path written with `/` or `\` (e.g. `python.exe` of `C:\Py\python.exe`). */
export function pathBaseName(path: string): string {
	const parts = path.split(/[\\/]/).filter(Boolean);
	return parts.length ? parts[parts.length - 1] : '';
}

/**
 * Why an SSH card cannot run here, or undefined when it can. The SSH runner types the password into ssh through a
 * pseudo terminal (Python `pty`), which exists only on macOS and Linux.
 */
export function sshCardUnsupportedReason(platform: RunnerPlatform): string | undefined {
	return platform === 'win32'
		? 'SSH cards do not run on Windows yet: they need a feature (a pseudo terminal for typing the password) that only macOS and Linux have. Run this card on macOS or Linux, or use a Shell card with the ssh command and an SSH key.'
		: undefined;
}
