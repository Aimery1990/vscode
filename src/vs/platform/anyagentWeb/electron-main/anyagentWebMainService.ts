/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { BrowserWindow } from 'electron';
import { hostname } from 'os';
import type * as wsTypes from 'ws';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../log/common/log.js';
import {
	ANYAGENT_WEB_MAX_MESSAGE_BYTES, anyAgentWebRetryDelay, encodeAnyAgentWebResponse, IAnyAgentWebConnectOptions, IAnyAgentWebPairResult,
	IAnyAgentWebRequest, IAnyAgentWebResponse, IAnyAgentWebService, IAnyAgentWebStatus, normalizePairingCode, parseAnyAgentWebServerMessage,
	parseAnyAgentWebServerUrl
} from '../common/anyagentWeb.js';

/** No welcome within this time after the socket opened: drop it and try again. */
const WELCOME_TIMEOUT_MS = 15_000;
/** A WebSocket ping goes out this often; no pong (or message) by the next one drops the connection. */
const KEEPALIVE_MS = 30_000;
const PAIR_TIMEOUT_MS = 20_000;
/** The relay closes the socket with this code when the computer is removed on the website. */
const UNPAIRED_CLOSE_CODE = 4001;

/**
 * ANYAG-0573 (UI-108): the AnyAgent Web connection of this computer. It lives in the main process: it must send an
 * `Authorization: Bearer <device token>` header (a browser WebSocket cannot) and one connection serves all windows.
 * Requests are handed to one window (the most recent one that asked to connect and is still open), which answers with
 * {@link respond}. The device token only passes through here; it is never logged or stored by this service.
 */
export class AnyAgentWebMainService extends Disposable implements IAnyAgentWebService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeStatus = this._register(new Emitter<IAnyAgentWebStatus>());
	readonly onDidChangeStatus = this._onDidChangeStatus.event;

	private readonly _onRequest = this._register(new Emitter<IAnyAgentWebRequest>());
	readonly onRequest = this._onRequest.event;

	private status: IAnyAgentWebStatus = { state: 'off' };
	private options: IAnyAgentWebConnectOptions | undefined;
	private socket: wsTypes.WebSocket | undefined;
	/** Bumped on every new socket / disconnect: events of an older socket are ignored. */
	private generation = 0;
	private attempt = 0;
	private retryTimer: ReturnType<typeof setTimeout> | undefined;
	private welcomeTimer: ReturnType<typeof setTimeout> | undefined;
	private keepAliveTimer: ReturnType<typeof setInterval> | undefined;
	/** Windows that can answer requests, the latest last. */
	private windows: number[] = [];
	private wsModule: Promise<typeof wsTypes> | undefined;

	constructor(@ILogService private readonly logService: ILogService) {
		super();
	}

	async getStatus(): Promise<IAnyAgentWebStatus> {
		return this.status;
	}

	async getDefaultDeviceName(): Promise<string> {
		return hostname().replace(/\.local$/i, '') || 'My computer';
	}

	async pair(serverUrl: string, code: string, deviceName: string): Promise<IAnyAgentWebPairResult> {
		const address = parseAnyAgentWebServerUrl(serverUrl);
		if (!address.ok) {
			return { ok: false, error: address.error };
		}
		const pairingCode = normalizePairingCode(code);
		if (!pairingCode) {
			return { ok: false, error: 'The pairing code has 8 letters or digits. Copy it from the website.' };
		}
		let response: Response;
		try {
			response = await fetch(address.pairUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ code: pairingCode, deviceName: deviceName.trim() || await this.getDefaultDeviceName() }),
				signal: AbortSignal.timeout(PAIR_TIMEOUT_MS)
			});
		} catch (err) {
			this.logService.warn(`[AnyAgentWeb] pairing with ${address.host} failed: ${errorText(err)}`);
			return { ok: false, error: `Could not reach ${address.host}. Check the address and the internet connection.` };
		}
		let body: Record<string, unknown> = {};
		try {
			body = await response.json() as Record<string, unknown>;
		} catch {
			// not JSON: handled by the status below
		}
		if (!response.ok) {
			this.logService.info(`[AnyAgentWeb] pairing with ${address.host}: the server answered ${response.status}`);
			if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404 || response.status === 410) {
				return { ok: false, error: 'The pairing code is wrong or has expired. Get a new code on the website and try again.' };
			}
			if (response.status === 429) {
				return { ok: false, error: 'Too many tries. Wait a minute and try again.' };
			}
			return { ok: false, error: `The server could not pair this computer (it answered ${response.status}).` };
		}
		const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
		const deviceToken = typeof body.deviceToken === 'string' ? body.deviceToken : '';
		if (!deviceId || !deviceToken) {
			return { ok: false, error: 'The server answered, but not with a device token. Is this the AnyAgent Web address?' };
		}
		this.logService.info(`[AnyAgentWeb] paired with ${address.host} as device ${deviceId}`);
		return { ok: true, deviceId, deviceToken };
	}

	async connect(windowId: number, options: IAnyAgentWebConnectOptions): Promise<IAnyAgentWebStatus> {
		this.windows = this.windows.filter(id => id !== windowId);
		this.windows.push(windowId);
		const address = parseAnyAgentWebServerUrl(options.serverUrl);
		if (!address.ok) {
			this.setStatus({ state: 'offline', serverUrl: options.serverUrl, deviceName: options.deviceName, message: address.error });
			return this.status;
		}
		const same = this.options && this.options.serverUrl === address.serverUrl && this.options.deviceToken === options.deviceToken;
		if (same && this.status.state !== 'off') {
			// another window joined; the open connection stays (an unpaired token is not tried again)
			this.options = { ...options, serverUrl: address.serverUrl };
			return this.status;
		}
		this.options = { ...options, serverUrl: address.serverUrl };
		this.attempt = 0;
		this.open();
		return this.status;
	}

	async disconnect(): Promise<void> {
		this.options = undefined;
		this.windows = [];
		this.closeSocket(1000, 'disconnected by the user');
		this.setStatus({ state: 'off' });
		this.logService.info('[AnyAgentWeb] disconnected');
	}

	async respond(id: string, response: IAnyAgentWebResponse): Promise<void> {
		this.send(encodeAnyAgentWebResponse(id, response));
	}

	override dispose(): void {
		this.options = undefined;
		this.closeSocket(1001, 'AnyAgent is closing');
		super.dispose();
	}

	// ---------------------------------------------------------------------------------------------

	private setStatus(status: IAnyAgentWebStatus): void {
		this.status = status;
		this._onDidChangeStatus.fire(status);
	}

	private baseStatus(): Pick<IAnyAgentWebStatus, 'serverUrl' | 'deviceName' | 'deviceId'> {
		return { serverUrl: this.options?.serverUrl, deviceName: this.options?.deviceName, deviceId: this.status.deviceId };
	}

	private clearTimers(): void {
		if (this.retryTimer) {
			clearTimeout(this.retryTimer);
			this.retryTimer = undefined;
		}
		if (this.welcomeTimer) {
			clearTimeout(this.welcomeTimer);
			this.welcomeTimer = undefined;
		}
		if (this.keepAliveTimer) {
			clearInterval(this.keepAliveTimer);
			this.keepAliveTimer = undefined;
		}
	}

	private closeSocket(code: number, reason: string): void {
		this.generation++;
		this.clearTimers();
		const socket = this.socket;
		this.socket = undefined;
		if (socket) {
			socket.removeAllListeners();
			socket.on('error', () => { /* closing anyway */ });
			try {
				if (socket.readyState === socket.OPEN) {
					socket.close(code, reason);
				} else {
					socket.terminate();
				}
			} catch {
				// already closed
			}
		}
	}

	private async open(): Promise<void> {
		this.closeSocket(1000, 'reconnecting');
		const options = this.options;
		if (!options) {
			return;
		}
		const address = parseAnyAgentWebServerUrl(options.serverUrl);
		if (!address.ok) {
			return;
		}
		const generation = this.generation;
		this.setStatus({ ...this.baseStatus(), state: 'connecting' });
		let ws: typeof wsTypes;
		try {
			ws = await (this.wsModule ??= import('ws'));
		} catch (err) {
			this.logService.error(`[AnyAgentWeb] the WebSocket module could not be loaded: ${errorText(err)}`);
			this.setStatus({ ...this.baseStatus(), state: 'offline', message: 'AnyAgent could not start the connection.' });
			return;
		}
		if (generation !== this.generation || this.options !== options) {
			return;
		}
		const socket = new ws.WebSocket(address.socketUrl, {
			headers: { Authorization: `Bearer ${options.deviceToken}` },
			maxPayload: ANYAGENT_WEB_MAX_MESSAGE_BYTES,
			handshakeTimeout: WELCOME_TIMEOUT_MS,
			perMessageDeflate: false
		});
		this.socket = socket;
		let alive = true;

		socket.on('unexpected-response', (request, response) => {
			const code = response.statusCode ?? 0;
			response.resume();
			request.destroy();
			if (generation !== this.generation) {
				return;
			}
			if (code === 401 || code === 403) {
				this.markUnpaired(address.host, String(code));
				return;
			}
			this.retryLater(`The server answered ${code}.`);
		});
		socket.on('open', () => {
			if (generation !== this.generation) {
				return;
			}
			this.logService.info(`[AnyAgentWeb] connected to ${address.host}; saying hello`);
			socket.send(JSON.stringify({ type: 'hello', deviceName: options.deviceName, appVersion: options.appVersion }));
			this.welcomeTimer = setTimeout(() => {
				if (generation === this.generation && this.status.state !== 'connected') {
					this.retryLater('The server did not answer.');
				}
			}, WELCOME_TIMEOUT_MS);
			this.keepAliveTimer = setInterval(() => {
				if (generation !== this.generation) {
					return;
				}
				if (!alive) {
					this.retryLater('The connection stopped answering.');
					return;
				}
				alive = false;
				try {
					socket.ping();
				} catch {
					// the close event follows
				}
			}, KEEPALIVE_MS);
		});
		socket.on('pong', () => { alive = true; });
		socket.on('ping', () => { alive = true; });
		socket.on('message', (data, isBinary) => {
			if (generation !== this.generation) {
				return;
			}
			alive = true;
			if (isBinary) {
				return;
			}
			this.onMessage(data.toString());
		});
		socket.on('error', err => {
			if (generation === this.generation) {
				this.logService.info(`[AnyAgentWeb] connection error: ${errorText(err)}`);
			}
		});
		socket.on('close', code => {
			if (generation !== this.generation) {
				return;
			}
			if (code === UNPAIRED_CLOSE_CODE) {
				this.markUnpaired(address.host, 'closed 4001');
				return;
			}
			this.retryLater(code === 1009 ? 'A message was too large.' : 'The connection was closed.');
		});
	}

	/** The server does not know this computer any more (401 / 403 on connect, or closed with 4001): no more tries. */
	private markUnpaired(host: string, why: string): void {
		this.logService.info(`[AnyAgentWeb] ${host} does not know this computer (${why}); not trying again`);
		this.closeSocket(1000, 'unpaired');
		this.setStatus({ ...this.baseStatus(), state: 'unpaired', message: 'This computer is not paired any more (it was removed on the website). Connect it again with a new pairing code.' });
	}

	private onMessage(raw: string): void {
		const msg = parseAnyAgentWebServerMessage(raw);
		switch (msg.type) {
			case 'welcome':
				if (this.welcomeTimer) {
					clearTimeout(this.welcomeTimer);
					this.welcomeTimer = undefined;
				}
				this.attempt = 0;
				this.setStatus({ ...this.baseStatus(), state: 'connected', deviceId: msg.deviceId || this.status.deviceId, connectedAt: Date.now() });
				this.logService.info(`[AnyAgentWeb] welcome (device ${msg.deviceId})`);
				return;
			case 'ping':
				this.send(JSON.stringify({ type: 'pong' }));
				return;
			case 'request': {
				const windowId = this.answeringWindow();
				if (windowId === undefined) {
					this.send(encodeAnyAgentWebResponse(msg.id, { ok: false, error: 'AnyAgent on the computer has no open window to answer.' }));
					return;
				}
				this._onRequest.fire({ windowId, id: msg.id, method: msg.method, params: msg.params });
				return;
			}
			case 'invalid':
				if (msg.id) {
					this.send(encodeAnyAgentWebResponse(msg.id, { ok: false, error: 'The request is not valid.' }));
				}
				return;
			default:
				return;
		}
	}

	private answeringWindow(): number | undefined {
		this.windows = this.windows.filter(id => {
			const win = BrowserWindow.fromId(id);
			return !!win && !win.isDestroyed();
		});
		return this.windows[this.windows.length - 1];
	}

	private send(text: string): void {
		const socket = this.socket;
		if (socket && socket.readyState === socket.OPEN) {
			socket.send(text);
		}
	}

	private retryLater(message: string): void {
		this.closeSocket(1000, 'retrying');
		if (!this.options) {
			return;
		}
		const delay = anyAgentWebRetryDelay(this.attempt++);
		const wait = Math.round(delay * (0.9 + Math.random() * 0.2));
		this.setStatus({ ...this.baseStatus(), state: 'offline', message, nextRetryAt: Date.now() + wait });
		this.logService.info(`[AnyAgentWeb] offline (${message}); trying again in ${Math.round(wait / 1000)} s`);
		const generation = this.generation;
		this.retryTimer = setTimeout(() => {
			if (generation === this.generation && this.options) {
				this.open();
			}
		}, wait);
	}
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
