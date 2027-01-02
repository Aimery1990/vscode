/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { FSWatcher, promises as fs, watch } from 'fs';
import { connect, Socket } from 'net';
import { join } from '../../../base/common/path.js';
import { isRecord, readJsonLines, writeJsonLine } from '../../anyagentMcpServer/node/jsonLines.js';
import { CHROME_EXTENSION_ORIGIN, CHROME_LINK_FILE, CHROME_LINK_FOLDER } from '../common/chromeLink.js';
import { readNativeMessages, writeNativeMessage } from './nativeMessages.js';

const CONNECT_TIMEOUT_MS = 5000;

/**
 * CI-355: `anyagent chrome-host`: Chrome starts it for our extension and ends it by closing stdin. It passes on what the
 * extension and AnyAgent say to each other and tells the extension whether AnyAgent is there (`{ link }`). While AnyAgent is
 * closed it waits for a change in the folder of the link, without looking again and again. Nothing else may be written to
 * stdout, and nothing that passes is logged.
 */
export async function runChromeHost(userDataPath: string, origin: string | undefined, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<void> {
	if (origin !== CHROME_EXTENSION_ORIGIN) {
		return;
	}
	const folder = join(userDataPath, CHROME_LINK_FOLDER);
	let socket: Socket | undefined, isOver = false, isChanged = true, wake = () => { };
	const over = () => { isOver = true; socket?.destroy(); wake(); };
	const changed = () => { isChanged = true; wake(); };

	let watcher: FSWatcher;
	try {
		watcher = watch(folder, changed);
	} catch {
		// (the user disconnected: there is no such folder)
		return;
	}
	watcher.on('error', over);
	input.on('end', over);
	input.on('close', over);
	output.on('error', over);
	readNativeMessages(input, message => { if (socket) { writeJsonLine(socket, message); } }, over);

	while (!isOver) {
		if (!isChanged) {
			await new Promise<void>(resolve => { wake = resolve; });
			continue;
		}
		isChanged = false;
		const open = await reach(join(folder, CHROME_LINK_FILE), line => writeNativeMessage(output, line));
		if (!open) {
			// (without the folder there is nothing to wait for)
			isOver ||= !await fs.stat(folder).then(() => true, () => false);
			continue;
		}
		if (isOver) {
			open.socket.destroy();
			break;
		}
		socket = open.socket;
		await open.closed;
		socket = undefined;
		if (!isOver) {
			writeNativeMessage(output, { link: false });
			// (it can be back already)
			isChanged = true;
		}
	}
	watcher.close();
}

/** Undefined: AnyAgent is not there or did not let us in. */
async function reach(file: string, onLine: (line: Record<string, unknown>) => void): Promise<{ readonly socket: Socket; readonly closed: Promise<void> } | undefined> {
	let link: unknown;
	try {
		link = JSON.parse(await fs.readFile(file, 'utf8'));
	} catch {
		return undefined;
	}
	if (!isRecord(link) || typeof link.socket !== 'string' || typeof link.secret !== 'string') {
		return undefined;
	}
	const socket = connect(link.socket), secret = link.secret;
	const closed = new Promise<void>(resolve => socket.on('close', () => resolve()));
	socket.on('error', () => { /* 'close' follows */ });
	socket.on('connect', () => writeJsonLine(socket, { hello: secret }));
	const timer = setTimeout(() => socket.destroy(), CONNECT_TIMEOUT_MS);
	const isIn = await Promise.race([closed.then(() => false), new Promise<boolean>(resolve => {
		let isReady = false;
		readJsonLines(socket, line => {
			if (isReady && isRecord(line)) {
				onLine(line);
			} else if (isRecord(line) && line.ready) {
				isReady = true;
				// (before anything AnyAgent says)
				onLine({ link: true });
				resolve(true);
			}
		}, () => socket.destroy());
	})]);
	clearTimeout(timer);
	return isIn ? { socket, closed } : undefined;
}
