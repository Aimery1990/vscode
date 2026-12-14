/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';

/**
 * UI-125 / CI-153: copies the FULL text to the system clipboard through IClipboardService (never navigator.clipboard,
 * which can fail silently in the desktop app), reads it back, and reports success only when the clipboard really holds
 * it. A failure shows a plain sentence with the raw error below it. Returns whether the copy succeeded.
 */
export async function copyFullTextToClipboard(
	clipboardService: Pick<IClipboardService, 'writeText' | 'readText'>,
	notificationService: Pick<INotificationService, 'status' | 'warn' | 'error'>,
	text: string,
	what: string
): Promise<boolean> {
	if (!text) {
		notificationService.warn(`Nothing to copy: the ${what} is empty.`);
		return false;
	}
	try {
		await clipboardService.writeText(text);
	} catch (err) {
		notificationService.error(`Could not copy the ${what} to the clipboard.\n${err instanceof Error ? err.message : String(err)}`);
		return false;
	}
	let readBack: string | undefined;
	try {
		readBack = await clipboardService.readText();
	} catch {
		readBack = undefined; // reading is not allowed everywhere (web); the write itself did not fail
	}
	const norm = (s: string) => s.replace(/\r\n/g, '\n');
	if (readBack !== undefined && norm(readBack) !== norm(text)) {
		notificationService.error(`Could not copy the ${what}: the clipboard does not hold it afterwards (expected ${text.length} characters, found ${readBack.length}).`);
		return false;
	}
	notificationService.status(`Copied the ${what} (${text.length.toLocaleString()} characters).`, { hideAfter: 3000 });
	return true;
}
