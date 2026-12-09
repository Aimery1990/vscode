/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/**
 * ANYAG-0573 (UI-108) AnyAgent Web: this computer connects OUT to the relay server (the website the user opens on the
 * phone) over a WebSocket and answers a few read-only requests. The socket lives in the main process because it has to
 * send an `Authorization` header (a browser WebSocket cannot) and one connection serves every window.
 */

/** The IPC channel of the main-process connection. */
export const ANYAGENT_WEB_CHANNEL = 'anyagentWeb';

/** Where the website runs unless the user types another address. */
export const DEFAULT_ANYAGENT_WEB_SERVER_URL = 'https://aimery.link/anyagent';

/** The largest message the connection receives or sends. */
export const ANYAGENT_WEB_MAX_MESSAGE_BYTES = 5 * 1024 * 1024;

/** The first and the longest wait before connecting again. */
export const ANYAGENT_WEB_FIRST_RETRY_MS = 1000;
export const ANYAGENT_WEB_MAX_RETRY_MS = 60_000;

/**
 * - `off`: not connecting (never paired, or disconnected)
 * - `connecting`: opening the connection
 * - `connected`: the server said welcome
 * - `offline`: the connection is down; it is tried again later
 * - `unpaired`: the server does not know this computer any more (removed on the website); not tried again
 */
export type AnyAgentWebState = 'off' | 'connecting' | 'connected' | 'offline' | 'unpaired';

export interface IAnyAgentWebStatus {
	readonly state: AnyAgentWebState;
	/** The server address (no token in it). */
	readonly serverUrl?: string;
	readonly deviceId?: string;
	readonly deviceName?: string;
	/** Plain words: why the connection is down (offline / unpaired). */
	readonly message?: string;
	/** When the next try happens (offline), ms since 1970. */
	readonly nextRetryAt?: number;
	/** When the server last said welcome, ms since 1970. */
	readonly connectedAt?: number;
}

export interface IAnyAgentWebConnectOptions {
	readonly serverUrl: string;
	readonly deviceToken: string;
	readonly deviceName: string;
	readonly appVersion: string;
}

export interface IAnyAgentWebPairResult {
	readonly ok: boolean;
	readonly deviceId?: string;
	readonly deviceToken?: string;
	readonly error?: string;
}

/** One request from the website, handed to the window `windowId` to answer. */
export interface IAnyAgentWebRequest {
	readonly windowId: number;
	readonly id: string;
	readonly method: string;
	readonly params: unknown;
}

export interface IAnyAgentWebResponse {
	readonly ok: boolean;
	readonly result?: unknown;
	readonly error?: string;
}

export const IAnyAgentWebService = createDecorator<IAnyAgentWebService>('anyagentWebService');

/** The main-process connection, used by every window over IPC. */
export interface IAnyAgentWebService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeStatus: Event<IAnyAgentWebStatus>;
	/** A request from the website; only the window with `windowId` answers it (with {@link respond}). */
	readonly onRequest: Event<IAnyAgentWebRequest>;

	getStatus(): Promise<IAnyAgentWebStatus>;
	/** The computer's name, as a starting value for the device name. */
	getDefaultDeviceName(): Promise<string>;
	/** Trades a pairing code from the website for this computer's device token. */
	pair(serverUrl: string, code: string, deviceName: string): Promise<IAnyAgentWebPairResult>;
	/** Connects (or keeps the open connection when nothing changed); the window `windowId` can answer requests. */
	connect(windowId: number, options: IAnyAgentWebConnectOptions): Promise<IAnyAgentWebStatus>;
	/** Closes the connection and stops trying. */
	disconnect(): Promise<void>;
	respond(id: string, response: IAnyAgentWebResponse): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit tested)
// ---------------------------------------------------------------------------------------------

export interface IAnyAgentWebServerAddress {
	readonly ok: true;
	/** The address to show and remember, e.g. `https://aimery.link/anyagent`. */
	readonly serverUrl: string;
	/** `POST` here with the pairing code. */
	readonly pairUrl: string;
	/** The device WebSocket. */
	readonly socketUrl: string;
	readonly host: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Checks a server address typed by the user and derives the pairing and socket addresses from it:
 * `https://aimery.link/anyagent` -> `https://aimery.link/anyagent/api/devices/pair` and
 * `wss://aimery.link/anyagent/ws/device`. `http://` is only allowed for this computer (local testing), so the device
 * token never travels unencrypted. Returns a plain-words error otherwise.
 */
export function parseAnyAgentWebServerUrl(input: string): IAnyAgentWebServerAddress | { readonly ok: false; readonly error: string } {
	const text = (input || '').trim();
	if (!text) {
		return { ok: false, error: 'Type the address of the AnyAgent Web server.' };
	}
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return { ok: false, error: 'This is not a web address. Example: https://aimery.link/anyagent' };
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		return { ok: false, error: 'The address must start with https://' };
	}
	if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) {
		return { ok: false, error: 'Use an https:// address (http:// only works for a server on this computer).' };
	}
	if (url.username || url.password) {
		return { ok: false, error: 'The address must not contain a user name or password.' };
	}
	const basePath = url.pathname.replace(/\/+$/, '');
	const origin = `${url.protocol}//${url.host}`;
	const wsOrigin = `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
	return {
		ok: true,
		serverUrl: `${origin}${basePath}`,
		pairUrl: `${origin}${basePath}/api/devices/pair`,
		socketUrl: `${wsOrigin}${basePath}/ws/device`,
		host: url.host
	};
}

/** The 8-character pairing code from the website: spaces and dashes are ignored, letters are upper-cased. */
export function normalizePairingCode(input: string): string | undefined {
	const code = (input || '').replace(/[\s-]+/g, '').toUpperCase();
	return /^[A-Z0-9]{8}$/.test(code) ? code : undefined;
}

/** How long to wait before try number `attempt` (0 = the first try after a drop): 1 s, 2 s, 4 s ... at most 60 s. */
export function anyAgentWebRetryDelay(attempt: number): number {
	const n = Math.max(0, Math.floor(attempt));
	return Math.min(ANYAGENT_WEB_MAX_RETRY_MS, ANYAGENT_WEB_FIRST_RETRY_MS * Math.pow(2, Math.min(n, 16)));
}

/** A message from the server, as far as this computer understands it. */
export type AnyAgentWebServerMessage =
	| { readonly type: 'welcome'; readonly deviceId: string }
	| { readonly type: 'ping' }
	| { readonly type: 'request'; readonly id: string; readonly method: string; readonly params: unknown }
	| { readonly type: 'other'; readonly messageType: string }
	| { readonly type: 'invalid'; readonly reason: string; readonly id?: string };

/** Reads one text message from the server. Never throws. */
export function parseAnyAgentWebServerMessage(raw: string): AnyAgentWebServerMessage {
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		return { type: 'invalid', reason: 'not JSON' };
	}
	if (!data || typeof data !== 'object' || Array.isArray(data)) {
		return { type: 'invalid', reason: 'not an object' };
	}
	const msg = data as Record<string, unknown>;
	switch (msg.type) {
		case 'welcome':
			return { type: 'welcome', deviceId: typeof msg.deviceId === 'string' ? msg.deviceId : '' };
		case 'ping':
			return { type: 'ping' };
		case 'request': {
			const id = typeof msg.id === 'string' || typeof msg.id === 'number' ? String(msg.id) : '';
			if (!id) {
				return { type: 'invalid', reason: 'request without id' };
			}
			if (typeof msg.method !== 'string' || !msg.method) {
				return { type: 'invalid', reason: 'request without method', id };
			}
			return { type: 'request', id, method: msg.method, params: msg.params ?? {} };
		}
		default:
			return { type: 'other', messageType: typeof msg.type === 'string' ? msg.type : '' };
	}
}

/** The text sent back for a request; an answer over 5 MB becomes an error answer. */
export function encodeAnyAgentWebResponse(id: string, response: IAnyAgentWebResponse): string {
	const body = response.ok
		? { type: 'response', id, ok: true, result: response.result ?? null }
		: { type: 'response', id, ok: false, error: response.error || 'The request failed.' };
	let text: string;
	try {
		text = JSON.stringify(body);
	} catch {
		text = JSON.stringify({ type: 'response', id, ok: false, error: 'The answer could not be sent.' });
	}
	if (byteLength(text) > ANYAGENT_WEB_MAX_MESSAGE_BYTES) {
		text = JSON.stringify({ type: 'response', id, ok: false, error: 'The answer is too large to send (over 5 MB).' });
	}
	return text;
}

function byteLength(text: string): number {
	// UTF-8 length without Node's Buffer (this file is shared with the window)
	let n = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c < 0x80) {
			n += 1;
		} else if (c < 0x800) {
			n += 2;
		} else if (c >= 0xd800 && c <= 0xdbff) {
			n += 4;
			i++;
		} else {
			n += 3;
		}
	}
	return n;
}
