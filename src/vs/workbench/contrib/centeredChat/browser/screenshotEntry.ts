/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';

/** CI-358: screenshots for the Agent Central input; only there on a Mac (electron-browser/screenshot.contribution.ts). */
export interface IScreenshotEntry {
	/** The PNG of the area the user picked; undefined: cancelled; 'notAllowed': macOS does not allow it yet. */
	take(): Promise<VSBuffer | 'notAllowed' | undefined>;
	/** Opens the page of System Settings where it is allowed. */
	openSettings(): void;
}

let entry: IScreenshotEntry | undefined;

export function registerScreenshotEntry(e: IScreenshotEntry): void {
	entry = e;
}

export function screenshotEntry(): IScreenshotEntry | undefined {
	return entry;
}

export const SCREENSHOT_NOT_ALLOWED_TEXT = 'macOS does not allow Any Agent to take pictures of the screen yet. Turn on Any Agent under Screen Recording in System Settings, then quit Any Agent and open it again.';
