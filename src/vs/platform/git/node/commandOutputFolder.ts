/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import * as os from 'os';
import { join } from '../../../base/common/path.js';

/*
 * CI-260 (ANYAG-1041): the folders that hold the output of a run's commands: `<temp>/anyagent-output-<random>`, readable by
 * this user only. The window writes the (filtered) output there; a day after its last file a folder is deleted.
 */

const PREFIX = 'anyagent-output-';
const NAME = /^anyagent-output-[A-Za-z0-9]{6}$/;
const KEEP_MS = 24 * 3600_000;

export async function createCommandOutputFolder(onError: (message: string) => void, temp = os.tmpdir(), now = Date.now()): Promise<string> {
	try {
		for (const name of (await fs.readdir(temp)).filter(n => NAME.test(n))) {
			const path = join(temp, name);
			// (lstat: a link with such a name is not followed)
			const stat = await fs.lstat(path).catch(() => undefined);
			if (stat?.isDirectory() && stat.uid === (process.getuid?.() ?? stat.uid) && now - stat.mtimeMs > KEEP_MS) {
				await fs.rm(path, { recursive: true, force: true }).catch(err => onError(`Could not delete the old command output ${path}: ${err instanceof Error ? err.message : String(err)}`));
			}
		}
	} catch (err) {
		onError(`Could not look for old command output: ${err instanceof Error ? err.message : String(err)}`);
	}
	return fs.realpath(await fs.mkdtemp(join(temp, PREFIX)));
}
