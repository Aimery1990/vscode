/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { Socket } from 'net';

/** Longer lines are refused: nothing a tool takes or gives is near this. */
export const MAX_LINE_BYTES = 32 * 1024 * 1024;

/** Reads a stream of JSON lines. A line that is no JSON is given to `onBad`; so is one that is too long. */
export function readJsonLines(stream: NodeJS.ReadableStream, onLine: (value: unknown) => void, onBad: () => void): void {
	let parts: Buffer[] = [];
	let size = 0;
	stream.on('data', (data: Buffer | string) => {
		let rest = typeof data === 'string' ? Buffer.from(data) : data;
		for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
			const line = Buffer.concat([...parts, rest.subarray(0, end)]).toString('utf8').trim();
			parts = [];
			size = 0;
			rest = rest.subarray(end + 1);
			if (!line) {
				continue;
			}
			let value: unknown;
			try {
				value = JSON.parse(line);
			} catch {
				onBad();
				continue;
			}
			onLine(value);
		}
		size += rest.length;
		if (size > MAX_LINE_BYTES) {
			parts = [];
			size = 0;
			onBad();
		} else if (rest.length) {
			parts.push(rest);
		}
	});
}

export function writeJsonLine(stream: Socket | NodeJS.WritableStream, value: unknown): void {
	stream.write(JSON.stringify(value) + '\n');
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
