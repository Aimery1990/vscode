/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import { createServer, Server, Socket } from 'net';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { join } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { createRandomIPCHandle } from '../../../base/parts/ipc/node/ipc.net.js';
import { ILogService } from '../../log/common/log.js';
import { IAnyAgentMcpServerService, IMcpServerLaunch, IMcpServerLink, IMcpServerRequest, McpServerAnswerLine, McpServerResponse, MCP_SERVER_LINK_FILE } from '../common/anyagentMcpServer.js';
import { isRecord, readJsonLines, writeJsonLine } from './jsonLines.js';

/** No hello within this time: the connection is closed. */
const HELLO_TIMEOUT_MS = 5000;

interface IWaiting {
	readonly socket: Socket;
	readonly lineId: number;
	readonly windowId: number;
}

/**
 * CI-312: the socket `anyagent mcp serve` connects to. Only programs of the same user can read the secret, and nothing
 * is answered before it was sent. Arguments and results are never logged.
 */
export class AnyAgentMcpServerMain extends Disposable implements IAnyAgentMcpServerService {
	declare readonly _serviceBrand: undefined;

	private readonly _onRequest = this._register(new Emitter<IMcpServerRequest>());
	readonly onRequest = this._onRequest.event;
	private readonly _onCancel = this._register(new Emitter<string>());
	readonly onCancel = this._onCancel.event;

	private _server: Promise<Server> | undefined;
	/** The connections that sent the secret. */
	private readonly _clients = new Set<Socket>();
	private readonly _sockets = new Set<Socket>();
	private readonly _waiting = new Map<string, IWaiting>();
	/** Windows that can answer, the latest last. */
	private _windows: number[] = [];
	private readonly _linkFile = join(this._userDataPath, MCP_SERVER_LINK_FILE);

	constructor(
		private readonly _userDataPath: string,
		private readonly _launch: IMcpServerLaunch,
		private readonly _isWindowOpen: (windowId: number) => boolean,
		private readonly _log: ILogService,
	) {
		super();
	}

	async getLaunch(): Promise<IMcpServerLaunch> {
		return this._launch;
	}

	async attach(windowId: number, isNew: boolean): Promise<void> {
		if (isNew) {
			this.windowGone(windowId);
		}
		this._windows = [...this._windows.filter(id => id !== windowId), windowId];
		if (!this._server) {
			const server = this._server = this._open();
			server.catch(() => { if (this._server === server) { this._server = undefined; } });
		}
		await this._server;
	}

	/** The window was closed or loads again: what it was doing is never answered. */
	windowGone(windowId: number): void {
		this._windows = this._windows.filter(id => id !== windowId);
		for (const [id, w] of this._waiting) {
			if (w.windowId === windowId) {
				this._waiting.delete(id);
				this._write(w.socket, { id: w.lineId, error: 'The AnyAgent window that ran this was closed or reloaded before it finished. Check whether the change was made before you try again.' });
			}
		}
	}

	async stop(): Promise<void> {
		const server = this._server;
		this._server = undefined;
		this._windows = [];
		for (const id of this._waiting.keys()) {
			this._onCancel.fire(id);
		}
		this._waiting.clear();
		this._sockets.forEach(s => s.destroy());
		if (server) {
			await fs.rm(this._linkFile, { force: true });
			(await server.catch(() => undefined))?.close();
			this._log.info('[AnyAgentMcpServer] stopped');
		}
	}

	async respond(id: string, response: McpServerResponse): Promise<void> {
		const w = this._waiting.get(id);
		if (w) {
			this._waiting.delete(id);
			this._write(w.socket, { id: w.lineId, ...response });
		}
	}

	async toolsChanged(): Promise<void> {
		this._clients.forEach(s => this._write(s, { toolsChanged: true }));
	}

	override dispose(): void {
		this.stop().catch(() => { /* closing */ });
		super.dispose();
	}

	private async _open(): Promise<Server> {
		const link: IMcpServerLink = { socket: createRandomIPCHandle(), secret: randomBytes(32).toString('hex') };
		const server = createServer(socket => this._accept(socket, link.secret));
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(link.socket, () => { server.off('error', reject); resolve(); });
		});
		server.on('error', error => this._log.error(`[AnyAgentMcpServer] ${toErrorMessage(error)}`));
		if (!isWindows) {
			await fs.chmod(link.socket, 0o600);
		}
		// (a new file, so that an old one with other rights is never written into)
		await fs.rm(this._linkFile, { force: true });
		await fs.writeFile(this._linkFile, JSON.stringify(link), { mode: 0o600, flag: 'wx' });
		this._log.info('[AnyAgentMcpServer] started');
		return server;
	}

	private _accept(socket: Socket, secret: string): void {
		let app: string | undefined;
		const timer = setTimeout(() => socket.destroy(), HELLO_TIMEOUT_MS);
		this._sockets.add(socket);
		socket.on('error', () => { /* 'close' follows */ });
		socket.on('close', () => {
			clearTimeout(timer);
			this._sockets.delete(socket);
			this._clients.delete(socket);
			for (const [id, w] of this._waiting) {
				if (w.socket === socket) {
					this._waiting.delete(id);
					this._onCancel.fire(id);
				}
			}
		});
		readJsonLines(socket, line => {
			if (!isRecord(line)) {
				return socket.destroy();
			}
			if (app !== undefined) {
				return this._request(socket, app, line);
			}
			if (typeof line.hello !== 'string' || !isSame(line.hello, secret)) {
				this._log.warn('[AnyAgentMcpServer] a connection without the right secret was refused');
				return socket.destroy();
			}
			clearTimeout(timer);
			app = String(line.app ?? '').replace(/[^\w .()-]/g, '').slice(0, 60) || 'an AI app';
			this._clients.add(socket);
			this._log.info(`[AnyAgentMcpServer] ${app} connected`);
			this._write(socket, { ready: true });
		}, () => socket.destroy());
	}

	private _request(socket: Socket, app: string, line: Record<string, unknown>): void {
		if (typeof line.cancel === 'number') {
			for (const [id, w] of this._waiting) {
				if (w.socket === socket && w.lineId === line.cancel) {
					this._waiting.delete(id);
					this._onCancel.fire(id);
				}
			}
			return;
		}
		if (typeof line.id !== 'number') {
			return;
		}
		this._windows = this._windows.filter(id => this._isWindowOpen(id));
		const windowId = this._windows.at(-1);
		if (windowId === undefined) {
			return this._write(socket, { id: line.id, error: 'AnyAgent has no open window. Open an AnyAgent window and try again.' });
		}
		const id = generateUuid();
		this._waiting.set(id, { socket, lineId: line.id, windowId });
		this._onRequest.fire({ windowId, id, app, ...(typeof line.call === 'string' ? { tool: line.call, args: isRecord(line.args) ? line.args : {} } : {}) });
	}

	private _write(socket: Socket, line: McpServerAnswerLine): void {
		if (!socket.destroyed) {
			writeJsonLine(socket, line);
		}
	}
}

export function isSame(a: string, b: string): boolean {
	const x = Buffer.from(a), y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}
