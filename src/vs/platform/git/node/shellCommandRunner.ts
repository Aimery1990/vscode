/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { win32 } from '../../../base/common/path.js';
import { OperatingSystem } from '../../../base/common/platform.js';
import { IGitExecResult, IShellExecRequest, LocalShellType } from '../common/localGitService.js';
import { IRunningProcessCommand, startProcessCommand } from './processCommandRunner.js';
import { shellNotFoundMessage as notFoundText } from '../common/shellNotFound.js';

/*
 * Runs the script of an AnyAgent `shell` component (CI-55): `<shell> -c <script> anyagent-shell`. The script is ONE
 * argv entry (spawn without a shell), so nothing is spliced into a command line here; the values of {variables} reach
 * the script only as environment variables (see customModules/common/shellComponent.ts). Non-interactive: stdin is
 * closed, the process has no controlling terminal (own session on POSIX) and its process group is killed on timeout /
 * cancel (processCommandRunner.ts). On Windows (CI-180) bash / sh are the Git Bash of Git for Windows; zsh is not available.
 */

const SHELL_CANDIDATES: Readonly<Record<LocalShellType, readonly string[]>> = {
	zsh: ['/bin/zsh', '/usr/bin/zsh', '/usr/local/bin/zsh', '/opt/homebrew/bin/zsh'],
	bash: ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash'],
	sh: ['/bin/sh', '/usr/bin/sh']
};

/** Variables of the app process that must not leak into user scripts (they change how Electron binaries behave). */
const REMOVED_ENV = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'ELECTRON_ENABLE_LOGGING', 'ELECTRON_ENABLE_STACK_DUMPING'];

/** Environment that keeps common tools from waiting for input. */
export const SHELL_NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
	GIT_TERMINAL_PROMPT: '0',
	DEBIAN_FRONTEND: 'noninteractive'
};

/**
 * CI-180: where Git for Windows' bash.exe may be, in order: next to a git.exe found on PATH (`<Git>\cmd\git.exe` ->
 * `<Git>\bin\bash.exe`), then the standard install folders. `C:\Windows\System32\bash.exe` (WSL) is never used: it
 * runs the script inside Linux, where Windows paths and variables do not work.
 */
export function windowsBashCandidates(env: Readonly<Record<string, string | undefined>>): string[] {
	const win = win32;
	const out: string[] = [];
	const pathVar = env['Path'] ?? env['PATH'] ?? '';
	for (const dir of pathVar.split(';').map(d => d.trim().replace(/^"|"$/g, '')).filter(Boolean)) {
		const leaf = win.basename(dir).toLowerCase();
		if (leaf === 'cmd' || leaf === 'bin') {
			const root = win.dirname(dir);
			if (/\\(mingw64|usr)$/i.test(root)) {
				out.push(win.join(win.dirname(root), 'bin', 'bash.exe'));
			} else {
				out.push(win.join(root, 'bin', 'bash.exe'));
			}
		}
	}
	for (const base of [env['ProgramFiles'], env['ProgramW6432'], env['ProgramFiles(x86)']]) {
		if (base) {
			out.push(win.join(base, 'Git', 'bin', 'bash.exe'));
		}
	}
	if (env['LOCALAPPDATA']) {
		out.push(win.join(env['LOCALAPPDATA'], 'Programs', 'Git', 'bin', 'bash.exe'));
	}
	return [...new Set(out)].filter(p => !/\\windows\\system32\\/i.test(p));
}

/** Shell locations to try on `platform` (a pure function: tested with any platform). */
export function shellCandidates(shell: LocalShellType, platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>): readonly string[] {
	if (platform === 'win32') {
		return shell === 'bash' || shell === 'sh' ? windowsBashCandidates(env) : [];
	}
	return SHELL_CANDIDATES[shell] ?? [];
}

/** Message when the shell is not on this computer (text in common/shellNotFound.ts). */
export function shellNotFoundMessage(shell: LocalShellType, platform: NodeJS.Platform): string {
	return notFoundText(shell, platform === 'win32' ? OperatingSystem.Windows : platform === 'linux' ? OperatingSystem.Linux : OperatingSystem.Macintosh);
}

/** Absolute path of a shell (first existing well-known location), or undefined on Windows when there is none. */
export function findShellExecutable(shell: LocalShellType, platform: NodeJS.Platform = process.platform, env: Readonly<Record<string, string | undefined>> = process.env, isFile: (p: string) => boolean = canRun): string | undefined {
	for (const candidate of shellCandidates(shell, platform, env)) {
		if (isFile(candidate)) {
			return candidate;
		}
	}
	return platform === 'win32' ? undefined : shell;
}

function canRun(candidate: string): boolean {
	try {
		fs.accessSync(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Absolute path of a shell (first existing well-known location), or its name for a PATH lookup. */
export function resolveShellExecutable(shell: LocalShellType): string {
	return findShellExecutable(shell) ?? shell;
}

/** Starts the script; the result promise never rejects. */
export function startShellCommand(request: IShellExecRequest): IRunningProcessCommand {
	if (process.platform === 'win32' && request.platformShell) {
		// CI-188: the AI Agent's commands on Windows run with cmd.exe (the tree is killed with taskkill)
		const comspec = process.env['ComSpec'] || 'cmd.exe';
		return startProcessCommand({
			executable: comspec,
			args: ['/d', '/s', '/c', request.script],
			label: 'cmd',
			baseEnv: SHELL_NON_INTERACTIVE_ENV,
			removeEnv: REMOVED_ENV,
			notFoundMessage: 'cmd.exe was not found on this computer.'
		}, { cwd: request.cwd, env: request.env, timeoutMs: request.timeoutMs, maxOutputBytes: request.maxOutputBytes, keepTail: request.keepTail, removeSecretEnv: request.removeSecretEnv });
	}
	if (!Object.prototype.hasOwnProperty.call(SHELL_CANDIDATES, request.shell)) {
		return { result: Promise.resolve<IGitExecResult>({ exitCode: -1, stdout: '', stderr: '', durationMs: 0, timedOut: false, error: `Unknown shell '${request.shell}' (use zsh, bash or sh).` }), kill: () => { } };
	}
	const executable = findShellExecutable(request.shell);
	if (!executable) {
		return { result: Promise.resolve<IGitExecResult>({ exitCode: -1, stdout: '', stderr: '', durationMs: 0, timedOut: false, error: shellNotFoundMessage(request.shell, process.platform) }), kill: () => { } };
	}
	return startProcessCommand({
		executable,
		args: ['-c', request.script, 'anyagent-shell'],
		label: request.shell,
		baseEnv: SHELL_NON_INTERACTIVE_ENV,
		removeEnv: REMOVED_ENV,
		notFoundMessage: shellNotFoundMessage(request.shell, process.platform)
	}, { cwd: request.cwd, env: request.env, timeoutMs: request.timeoutMs, maxOutputBytes: request.maxOutputBytes, keepTail: request.keepTail, removeSecretEnv: request.removeSecretEnv });
}

/** Runs the script and waits for the result (never rejects). */
export function runShellCommand(request: IShellExecRequest): Promise<IGitExecResult> {
	return startShellCommand(request).result;
}
