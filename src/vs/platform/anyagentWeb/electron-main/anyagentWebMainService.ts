/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { BrowserWindow } from 'electron';
import type * as wsTypes from 'ws';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { computerName } from '../../anyagentInstallation/electron-main/installationMainService.js';
import { ILogService } from '../../log/common/log.js';
import {
	ANYAGENT_WEB_MAX_MESSAGE_BYTES, anyAgentWebRetryDelay, encodeAnyAgentWebResponse, IAnyAgentWebConnectOptions, IAnyAgentWebDeviceRequest,
	IAnyAgentWebDeviceRequestPoll, IAnyAgentWebRequest, IAnyAgentWebResponse, IAnyAgentWebService, IAnyAgentWebStatus, IAnyAgentWebUnpairResult, parseAnyAgentWebServerMessage,
	parseAnyAgentWebServerUrl, readAnyAgentWebDeviceRequest, readAnyAgentWebDeviceRequestPoll, readAnyAgentWebUnpair
} from '../common/anyagentWeb.js';

/** No welcome within this time after the socket opened: drop it and try again. */
const WELCOME_TIMEOUT_MS = 15_000;
/** A WebSocket ping goes out this often; no pong (or message) by the next one drops the connection. */
const KEEPALIVE_MS = 30_000;
const REQUEST_TIMEOUT_MS = 20_000;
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
	/** Connect requests waiting for an answer: the poll secret stays here, windows only know the request id. */
	private readonly deviceRequests = new Map<string, { readonly pollUrl: string; readonly host: string; readonly pollSecret: string; readonly expiresAt: number }>();

	/** `installationId` goes along when connecting, so that the server knows which installation this computer is (CI-360). */
	constructor(private readonly installationId: string, @ILogService private readonly logService: ILogService) {
		super();
	}

	async getStatus(): Promise<IAnyAgentWebStatus> {
		return this.status;
	}

	async getDefaultDeviceName(): Promise<string> {
		return computerName();
	}

	async createDeviceRequest(serverUrl: string, deviceName: string, appVersion: string): Promise<IAnyAgentWebDeviceRequest> {
		const address = parseAnyAgentWebServerUrl(serverUrl);
		if (!address.ok) {
			return { ok: false, error: address.error };
		}
		let response: Response;
		try {
			response = await fetch(address.requestUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: deviceName.trim() || await this.getDefaultDeviceName(), appVersion }),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			});
		} catch (err) {
			this.logService.warn(`[AnyAgentWeb] asking ${address.host} to connect failed: ${errorText(err)}`);
			return { ok: false, error: `Could not reach ${address.host}. Check the internet connection and try again.` };
		}
		const body = await response.json().catch(() => undefined);
		const { pollSecret, ...result } = readAnyAgentWebDeviceRequest(response.status, body, address.serverUrl);
		if (!result.ok || !result.requestId || !pollSecret) {
			this.logService.info(`[AnyAgentWeb] asking ${address.host} to connect: the server answered ${response.status}`);
			return { ok: false, error: result.error };
		}
		this.forgetOldRequests();
		this.deviceRequests.set(result.requestId, { pollUrl: address.pollUrl, host: address.host, pollSecret, expiresAt: result.expiresAt ?? Date.now() + 10 * 60 * 1000 });
		this.logService.info(`[AnyAgentWeb] asked ${address.host} to connect; waiting for the user to allow it in the browser`);
		return result;
	}

	async pollDeviceRequest(requestId: string): Promise<IAnyAgentWebDeviceRequestPoll> {
		const request = this.deviceRequests.get(requestId);
		if (!request) {
			return { state: 'failed', error: 'This connect request was cancelled.' };
		}
		let response: Response;
		try {
			response = await fetch(request.pollUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ request_id: requestId, poll_secret: request.pollSecret }),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			});
		} catch {
			// a short network problem: the next poll tries again
			return Date.now() < request.expiresAt ? { state: 'pending', error: `Could not reach ${request.host}.` } : this.endRequest(requestId, { state: 'expired' });
		}
		const body = await response.json().catch(() => undefined);
		const answer = readAnyAgentWebDeviceRequestPoll(response.status, body);
		if (answer.state === 'pending') {
			return Date.now() < request.expiresAt + 30_000 ? answer : this.endRequest(requestId, { state: 'expired' });
		}
		this.logService.info(`[AnyAgentWeb] connect request at ${request.host}: ${answer.state}${answer.deviceId ? ` (device ${answer.deviceId})` : ''}`);
		return this.endRequest(requestId, answer);
	}

	async cancelDeviceRequest(requestId: string): Promise<void> {
		this.deviceRequests.delete(requestId);
	}

	private endRequest(requestId: string, answer: IAnyAgentWebDeviceRequestPoll): IAnyAgentWebDeviceRequestPoll {
		this.deviceRequests.delete(requestId);
		return answer;
	}

	private forgetOldRequests(): void {
		const now = Date.now();
		for (const [id, r] of this.deviceRequests) {
			if (r.expiresAt + 60_000 < now) {
				this.deviceRequests.delete(id);
			}
		}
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

	async unpairDevice(serverUrl: string, deviceToken: string): Promise<IAnyAgentWebUnpairResult> {
		const address = parseAnyAgentWebServerUrl(serverUrl);
		if (!address.ok) {
			return { removed: false, error: `The website address is not valid, so this computer could not be removed there. Original error: ${address.error}` };
		}
		let response: Response;
		try {
			response = await fetch(address.unpairUrl, {
				method: 'POST',
				headers: { 'Authorization': `Bearer ${deviceToken}` },
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			});
		} catch (err) {
			this.logService.warn(`[AnyAgentWeb] removing this computer at ${address.host} failed: ${errorText(err)}`);
			return { removed: false, error: `Could not reach ${address.host}. Original error: ${errorText(err)}` };
		}
		const body = await response.json().catch(() => undefined);
		const result = readAnyAgentWebUnpair(response.status, body, address.host);
		this.logService.info(`[AnyAgentWeb] removing this computer at ${address.host}: the server answered ${response.status}`);
		return result;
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
			socket.send(JSON.stringify({ type: 'hello', deviceName: options.deviceName, appVersion: options.appVersion, installationId: this.installationId }));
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
		this.setStatus({ ...this.baseStatus(), state: 'unpaired', message: 'This computer was removed on the website. Click Connect to Web to connect it again.' });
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
