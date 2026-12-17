/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { OperatingSystem, OS } from '../../../base/common/platform.js';

/**
 * CI-182: message when the shell a Shell card asks for is not installed. macOS keeps its old text; on Linux (where zsh
 * is often missing) it says that bash is the usual shell there and how to install zsh; on Windows it says to install
 * Git for Windows (CI-180).
 */
export function shellNotFoundMessage(shell: string, os: OperatingSystem = OS): string {
	// CI-180: on Windows bash / sh are Git Bash (part of Git for Windows); zsh does not exist there
	if (os === OperatingSystem.Windows) {
		return shell === 'zsh'
			? 'zsh is not available on Windows. Pick bash or sh (they run in Git Bash, part of Git for Windows).'
			: `${shell} was not found on this computer. Install Git for Windows (https://git-scm.com/download/win), which includes Git Bash, then run the card again.`;
	}
	if (os === OperatingSystem.Linux && shell === 'zsh') {
		return 'zsh was not found on this computer. Pick bash (installed on most Linux systems) or sh in the card, or install zsh (for example: sudo apt install zsh, or sudo dnf install zsh).';
	}
	return `${shell} was not found on this computer. Pick another shell.`;
}
