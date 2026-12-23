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

/** Where the website runs (the stored address `anyagentWeb.serverUrl` wins, for local testing). */
export const DEFAULT_ANYAGENT_WEB_SERVER_URL = 'https://urbay.ai/anyagent';

/** The default address before CI-184 (2026-12-17). A stored value equal to it moves to the new default. */
export const LEGACY_DEFAULT_ANYAGENT_WEB_SERVER_URL = 'https://aimery.link/anyagent';

/**
 * CI-184: the server address to use for a stored value. Nothing stored, or the old default (any case, with or without a
 * trailing `/`), gives the current default; any other (custom) address is kept as it is.
 */
export function effectiveAnyAgentWebServerUrl(stored: string | undefined): string {
	const value = (stored ?? '').trim();
	if (!value || value.replace(/\/+$/, '').toLowerCase() === LEGACY_DEFAULT_ANYAGENT_WEB_SERVER_URL) {
		return DEFAULT_ANYAGENT_WEB_SERVER_URL;
	}
	return value;
}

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

/**
 * ANYAG-0580 (UI-109): connecting is one click, like `gh auth login`. The computer asks the server to be connected,
 * opens the allow page in the browser and polls until someone signed in clicks Allow (or Cancel) there.
 */
export interface IAnyAgentWebDeviceRequest {
	readonly ok: boolean;
	/** Identifies the request for {@link IAnyAgentWebService.pollDeviceRequest}; the poll secret stays in the main process. */
	readonly requestId?: string;
	/** The code shown on both sides to compare, e.g. `ABCD-EFGH`. */
	readonly userCode?: string;
	/** The allow page, always on the server's own address. */
	readonly approveUrl?: string;
	/** ms since 1970. */
	readonly expiresAt?: number;
	readonly error?: string;
}

/** `pending`: keep polling; `failed`: a plain-words `error`, stop. */
export type AnyAgentWebDeviceRequestState = 'pending' | 'approved' | 'denied' | 'expired' | 'failed';

export interface IAnyAgentWebDeviceRequestPoll {
	readonly state: AnyAgentWebDeviceRequestState;
	/** Only with `approved`: the token, handed out once. */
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
	/** Asks the server to connect this computer (no input from the user); open `approveUrl` in the browser next. */
	createDeviceRequest(serverUrl: string, deviceName: string, appVersion: string): Promise<IAnyAgentWebDeviceRequest>;
	/** Asks the server once whether the request was answered. A network problem is `pending` with an `error`. */
	pollDeviceRequest(requestId: string): Promise<IAnyAgentWebDeviceRequestPoll>;
	/** Forgets a request (the user cancelled on the computer). */
	cancelDeviceRequest(requestId: string): Promise<void>;
	/** Connects (or keeps the open connection when nothing changed); the window `windowId` can answer requests. */
	connect(windowId: number, options: IAnyAgentWebConnectOptions): Promise<IAnyAgentWebStatus>;
	/** Closes the connection and stops trying. */
	disconnect(): Promise<void>;
	/**
	 * CI-244: asks the server to remove this computer from the account (its device token proves which one), so the
	 * website no longer lists it. Never throws: a network problem is `{ removed: false, error }`.
	 */
	unpairDevice(serverUrl: string, deviceToken: string): Promise<IAnyAgentWebUnpairResult>;
	respond(id: string, response: IAnyAgentWebResponse): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit tested)
// ---------------------------------------------------------------------------------------------

export interface IAnyAgentWebServerAddress {
	readonly ok: true;
	/** The address to show and remember, e.g. `https://urbay.ai/anyagent`. */
	readonly serverUrl: string;
	/** `POST {name, appVersion}` here to ask to be connected. */
	readonly requestUrl: string;
	/** `POST {request_id, poll_secret}` here until the request is answered. */
	readonly pollUrl: string;
	/** The device WebSocket. */
	readonly socketUrl: string;
	/** CI-244: `POST` here with the device token (Authorization: Bearer) to remove this computer from the account. */
	readonly unpairUrl: string;
	readonly host: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Checks a server address and derives the connect and socket addresses from it:
 * `https://urbay.ai/anyagent` -> `https://urbay.ai/anyagent/api/device-requests` (+ `/poll`) and
 * `wss://urbay.ai/anyagent/ws/device`. `http://` is only allowed for this computer (local testing), so the device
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
		return { ok: false, error: 'This is not a web address. Example: https://urbay.ai/anyagent' };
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
		requestUrl: `${origin}${basePath}/api/device-requests`,
		pollUrl: `${origin}${basePath}/api/device-requests/poll`,
		socketUrl: `${wsOrigin}${basePath}/ws/device`,
		unpairUrl: `${origin}${basePath}/api/device/unpair`,
		host: url.host
	};
}

/** CI-244: the answer of the server to the computer's own Disconnect. */
export interface IAnyAgentWebUnpairResult {
	/** The server no longer lists this computer (removed now, or it was already removed there). */
	readonly removed: boolean;
	/** Not removed: one plain sentence, then "Original error: ..." with what the server or the network said. */
	readonly error?: string;
}

/**
 * CI-244: reads the server's answer to `POST /api/device/unpair`. 200 = removed; 401 = the server does not know this
 * token (the computer was already removed on the website): removed too. Anything else is an error with the raw answer.
 */
export function readAnyAgentWebUnpair(httpStatus: number, body: unknown, host: string): IAnyAgentWebUnpairResult {
	const b = body && typeof body === 'object' ? body as Record<string, unknown> : {};
	if ((httpStatus === 200 && b.ok === true) || httpStatus === 401) {
		return { removed: true };
	}
	const raw = typeof b.error === 'string' && b.error ? b.error : JSON.stringify(body ?? null);
	return { removed: false, error: `${host} did not remove this computer from your account. Original error: (${httpStatus}) ${raw}` };
}

/** The code to compare (`ABCD-EFGH`): 8 letters or digits, shown with a dash in the middle. */
function readUserCode(value: unknown): string | undefined {
	const code = typeof value === 'string' ? value.replace(/[\s-]+/g, '').toUpperCase() : '';
	return /^[A-Z0-9]{8}$/.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : undefined;
}

/**
 * The allow page to open in the browser. The server's `approve_url` is used only when it is on the server's own
 * address (same origin and base path); otherwise the page address is made here, so a reply can never send the
 * browser somewhere else.
 */
export function anyAgentWebApproveUrl(serverUrl: string, userCode: string, fromServer: unknown): string {
	const own = `${serverUrl}/#/approve/${userCode}`;
	if (typeof fromServer !== 'string') {
		return own;
	}
	try {
		const url = new URL(fromServer);
		const base = new URL(serverUrl);
		const inside = url.origin === base.origin && (url.pathname === `${base.pathname.replace(/\/+$/, '')}/` || url.pathname === base.pathname);
		return inside && !url.username && !url.password ? url.href : own;
	} catch {
		return own;
	}
}

/** Reads the server's answer to "connect this computer". `pollSecret` is returned separately (it never leaves the main process). */
export function readAnyAgentWebDeviceRequest(httpStatus: number, body: unknown, serverUrl: string): IAnyAgentWebDeviceRequest & { readonly pollSecret?: string } {
	const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
	if (httpStatus === 429) {
		return { ok: false, error: 'Too many tries. Wait a few minutes and try again.' };
	}
	if (httpStatus < 200 || httpStatus >= 300) {
		return { ok: false, error: `The server could not start connecting this computer (it answered ${httpStatus}).` };
	}
	const requestId = typeof b.request_id === 'string' ? b.request_id : '';
	const pollSecret = typeof b.poll_secret === 'string' ? b.poll_secret : '';
	const userCode = readUserCode(b.user_code);
	if (!requestId || !pollSecret || !userCode) {
		return { ok: false, error: 'The server answered, but not like AnyAgent Web. Is the address right?' };
	}
	const expiresAt = typeof b.expires_at === 'number' && b.expires_at > 0 ? b.expires_at : Date.now() + 10 * 60 * 1000;
	return { ok: true, requestId, pollSecret, userCode, approveUrl: anyAgentWebApproveUrl(serverUrl, userCode, b.approve_url), expiresAt };
}

/** Reads one poll answer. */
export function readAnyAgentWebDeviceRequestPoll(httpStatus: number, body: unknown): IAnyAgentWebDeviceRequestPoll {
	const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
	if (httpStatus === 410 || b.status === 'expired') {
		return { state: 'expired' };
	}
	if (httpStatus === 404) {
		return { state: 'failed', error: 'The server does not know this request any more. Click Connect to Web to try again.' };
	}
	if (httpStatus === 429 || httpStatus >= 500) {
		// try again on the next poll
		return { state: 'pending', error: `The server answered ${httpStatus}.` };
	}
	if (httpStatus < 200 || httpStatus >= 300) {
		return { state: 'failed', error: `The server answered ${httpStatus}.` };
	}
	switch (b.status) {
		case 'pending':
			return { state: 'pending' };
		case 'denied':
			return { state: 'denied' };
		case 'approved': {
			const deviceId = typeof b.device_id === 'string' ? b.device_id : '';
			const deviceToken = typeof b.device_token === 'string' ? b.device_token : '';
			return deviceId && deviceToken
				? { state: 'approved', deviceId, deviceToken }
				: { state: 'failed', error: 'The server allowed this computer but sent no device token.' };
		}
		default:
			return { state: 'failed', error: 'The server answered, but not like AnyAgent Web.' };
	}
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
