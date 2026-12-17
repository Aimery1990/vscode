/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { OperatingSystem, OS } from '../../../../base/common/platform.js';

/*
 * CI-182: words in AnyAgent's UI that name a part of the operating system (the file manager, the place where secrets
 * are kept). One place, so macOS, Windows and Linux each get their own words and
 * the macOS text stays exactly as it was.
 */

/** Label of the action that shows a file or folder in the system file manager. */
export function revealInOsLabel(os: OperatingSystem = OS): string {
	switch (os) {
		case OperatingSystem.Macintosh: return 'Reveal in Finder';
		case OperatingSystem.Windows: return 'Reveal in File Explorer';
		default: return 'Open Containing Folder';
	}
}

/** Short name of where the operating system keeps saved secrets (API keys, tokens). */
export function secretStoreName(os: OperatingSystem = OS): string {
	switch (os) {
		case OperatingSystem.Macintosh: return 'OS Keychain';
		case OperatingSystem.Windows: return 'Windows Data Protection';
		default: return 'system keyring';
	}
}
