/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes } from 'crypto';
import * as net from 'net';
import type { Duplex } from 'stream';

/*
 * CI-316 (ANYAG-1287): Oracle's driver takes no connection that is already open (an SSH tunnel), and can not be closed at
 * once. It can go through a SOCKS5 proxy, so it goes through this one: on this computer only, for one database session,
 * with a password that only this session knows. The driver also asks it for the server a cluster sends it to.
 */

export interface IOracleRelay {
	readonly port: number;
	readonly username: string;
	readonly password: string;
	/** Why the last server could not be reached: the original error, the driver only gets a number. */
	readonly failure: unknown;
	/** The session is connected: no further connections. */
	stopListening(): void;
	destroy(): void;
}

const VERSION = 5;
const WITH_PASSWORD = 2;
const REFUSED = Buffer.from([VERSION, 1, 0, 1, 0, 0, 0, 0, 0, 0]);
const CONNECTED = Buffer.from([VERSION, 0, 0, 1, 0, 0, 0, 0, 0, 0]);

/** `host` and `port` of a CONNECT request; undefined while it is not complete. */
function requestTarget(b: Buffer): { readonly host: string; readonly port: number; readonly length: number } | undefined {
	const type = b[3];
	const start = type === 3 ? 5 : 4;
	const size = type === 1 ? 4 : type === 4 ? 16 : b[4];
	const end = start + size;
	if (b.length < 5 || b.length < end + 2) {
		return undefined;
	}
	const raw = b.subarray(start, end);
	const host = type === 3 ? raw.toString('latin1')
		: type === 1 ? raw.join('.')
			: Array.from({ length: 8 }, (_, i) => raw.readUInt16BE(i * 2).toString(16)).join(':');
	return { host, port: b.readUInt16BE(end), length: end + 2 };
}

/** Undefined: the first `count` lengths and their texts are not all there yet. */
function signIn(b: Buffer): { readonly username: string; readonly password: string; readonly length: number } | undefined {
	const nameEnd = 2 + (b[1] ?? 0);
	const end = nameEnd + 1 + (b[nameEnd] ?? 0);
	return b.length < 2 || b.length <= nameEnd || b.length < end ? undefined
		: { username: b.subarray(2, nameEnd).toString(), password: b.subarray(nameEnd + 1, end).toString(), length: end };
}

export async function openOracleRelay(open: (host: string, port: number) => Promise<Duplex>): Promise<IOracleRelay> {
	const username = randomBytes(16).toString('hex');
	const password = randomBytes(24).toString('hex');
	const streams = new Set<Duplex>();
	let failure: unknown;
	let destroyed = false;
	const keep = (stream: Duplex) => {
		streams.add(stream);
		stream.on('error', () => stream.destroy());
		stream.on('close', () => streams.delete(stream));
	};

	const serve = (client: net.Socket) => {
		keep(client);
		client.setNoDelay(true);
		let received = Buffer.alloc(0);
		let step: 'greeting' | 'signIn' | 'request' = 'greeting';
		const onData = (data: Buffer) => {
			received = Buffer.concat([received, data]);
			if (step === 'greeting') {
				const length = 2 + (received[1] ?? 0);
				if (received.length < 2 || received.length < length) {
					return;
				}
				if (received[0] !== VERSION || !received.subarray(2, length).includes(WITH_PASSWORD)) {
					client.destroy();
					return;
				}
				received = received.subarray(length);
				step = 'signIn';
				client.write(Buffer.from([VERSION, WITH_PASSWORD]));
			}
			if (step === 'signIn') {
				const given = signIn(received);
				if (!given) {
					return;
				}
				if (given.username !== username || given.password !== password) {
					client.destroy();
					return;
				}
				received = received.subarray(given.length);
				step = 'request';
				client.write(Buffer.from([1, 0]));
			}
			const target = requestTarget(received);
			if (!target) {
				return;
			}
			client.off('data', onData);
			client.pause();
			const early = received.subarray(target.length);
			open(target.host, target.port).then(server => {
				if (destroyed || client.destroyed) {
					server.destroy();
					return;
				}
				failure = undefined;
				keep(server);
				client.on('close', () => server.destroy());
				server.on('close', () => client.destroySoon());
				client.write(CONNECTED);
				if (early.length > 0) {
					server.write(early);
				}
				client.pipe(server);
				server.pipe(client);
			}, err => {
				failure = err;
				client.end(REFUSED);
			});
		};
		client.on('data', onData);
	};

	const listener = net.createServer(serve);
	await new Promise<void>((resolve, reject) => {
		listener.once('error', reject);
		listener.listen(0, '127.0.0.1', resolve);
	});
	listener.on('error', () => { });
	return {
		port: (listener.address() as net.AddressInfo).port, username, password,
		get failure() { return failure; },
		stopListening: () => { listener.close(); },
		destroy: () => {
			destroyed = true;
			listener.close();
			for (const stream of [...streams]) {
				stream.destroy();
			}
		}
	};
}

/** A network connection of its own to the server. */
export function connectTcp(host: string, port: number): Promise<Duplex> {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host, port });
		socket.setNoDelay(true);
		socket.once('error', reject);
		socket.once('connect', () => { socket.off('error', reject); resolve(socket); });
	});
}
