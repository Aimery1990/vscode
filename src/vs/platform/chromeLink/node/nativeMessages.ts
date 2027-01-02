/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isRecord } from '../../anyagentMcpServer/node/jsonLines.js';

/*
 * Chrome's native messaging: each message is JSON in UTF-8 behind its length (4 bytes). Chrome takes at most 1 MB at once,
 * so a longer message goes as `{ part, last? }` with pieces of its text; the extension puts them together.
 */

/** Chrome never sends more. */
const MAX_IN_BYTES = 64 * 1024 * 1024;
/** (a character has at most 3 bytes, and a quote in a piece becomes two characters) */
const PART_CHARS = 250_000;

export function readNativeMessages(stream: NodeJS.ReadableStream, onMessage: (value: Record<string, unknown>) => void, onBad: () => void): void {
	let parts: Buffer[] = [], size = 0, length = -1, isBad = false;
	stream.on('data', (data: Buffer) => {
		parts.push(data);
		size += data.length;
		while (!isBad && size >= (length < 0 ? 4 : length)) {
			const all = parts.length === 1 ? parts[0] : Buffer.concat(parts);
			if (length < 0) {
				length = all.readUInt32LE(0);
				isBad = length > MAX_IN_BYTES;
				parts = [all.subarray(4)];
				size -= 4;
				continue;
			}
			let value: unknown;
			try {
				value = JSON.parse(all.subarray(0, length).toString('utf8'));
			} catch {
				// (said below)
			}
			parts = [all.subarray(length)];
			size -= length;
			length = -1;
			isBad = !isRecord(value);
			if (isRecord(value)) {
				onMessage(value);
			}
		}
		if (isBad) {
			onBad();
		}
	});
}

export function writeNativeMessage(stream: NodeJS.WritableStream, value: object): void {
	const text = JSON.stringify(value);
	if (text.length <= PART_CHARS) {
		return write(stream, text);
	}
	for (let i = 0; i < text.length; i += PART_CHARS) {
		write(stream, JSON.stringify({ part: text.slice(i, i + PART_CHARS), ...(i + PART_CHARS >= text.length ? { last: true } : {}) }));
	}
}

function write(stream: NodeJS.WritableStream, text: string): void {
	const body = Buffer.from(text), head = Buffer.alloc(4);
	head.writeUInt32LE(body.length);
	stream.write(Buffer.concat([head, body]));
}
