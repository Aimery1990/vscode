/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { VSBuffer } from '../../../base/common/buffer.js';
import { join } from '../../../base/common/path.js';

/** CI-358: the Mac's own screenshot tool (the one behind Shift+Cmd+4). */
const SCREENCAPTURE = '/usr/sbin/screencapture';

export interface IScreenshotHost {
	/** Whether macOS allows pictures of the screen now. */
	allowed(): boolean;
	/** Lets macOS ask for it (its own question comes once only; it also puts the app on the list in System Settings). */
	ask(): Promise<unknown>;
	/** Lets the user pick an area or a window and writes the picture to `file`; resolves with what the tool printed. */
	capture(file: string): Promise<string>;
}

/** Starts the tool: -i the user picks an area (Space: a window, Esc: nothing), -x no sound. */
export function captureToFile(file: string): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(SCREENCAPTURE, ['-i', '-x', file], (error, _stdout, stderr) => {
			if (typeof error?.code === 'string') {
				reject(error); // the tool could not be started
			} else {
				resolve(String(stderr ?? '').trim());
			}
		});
	});
}

/**
 * CI-358: one screenshot picked by the user. The picture is written to a private temporary folder, read and deleted;
 * nothing goes to the Desktop or the clipboard. Only one at a time: a second call while one is open gives nothing.
 */
export class ScreenshotTaker {

	private open = false;

	constructor(private readonly host: IScreenshotHost, private readonly temp = tmpdir()) { }

	/** The PNG; undefined when the user cancelled it or one is open already; 'notAllowed' without the macOS permission. */
	async take(): Promise<VSBuffer | 'notAllowed' | undefined> {
		if (this.open) {
			return undefined;
		}
		this.open = true;
		let folder: string | undefined;
		try {
			if (!this.host.allowed()) {
				// without it macOS gives a picture of the bare desktop, so none is taken
				await this.host.ask().catch(() => undefined);
				return 'notAllowed';
			}
			folder = await fs.promises.mkdtemp(join(this.temp, 'anyagent-screenshot-')); // only this user can open it
			const file = join(folder, 'screenshot.png');
			const printed = await this.host.capture(file);
			const data = await fs.promises.readFile(file).catch(() => undefined);
			if (data?.byteLength) {
				return VSBuffer.wrap(data);
			}
			if (printed) {
				throw new Error(printed);
			}
			return undefined;
		} finally {
			this.open = false;
			if (folder) {
				await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => undefined);
			}
		}
	}
}
