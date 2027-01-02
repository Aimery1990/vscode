/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import { createServer, Server, Socket } from 'net';
import { homedir } from 'os';
import { Sequencer } from '../../../base/common/async.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { dirname, join } from '../../../base/common/path.js';
import { createRandomIPCHandle } from '../../../base/parts/ipc/node/ipc.net.js';
import { isSame } from '../../anyagentMcpServer/node/anyagentMcpServerMain.js';
import { isRecord, readJsonLines, writeJsonLine } from '../../anyagentMcpServer/node/jsonLines.js';
import { ILogService } from '../../log/common/log.js';
import { CHROME_EXTENSION_ORIGIN, CHROME_HOST_NAME, CHROME_LINK_FILE, CHROME_LINK_FOLDER, ChromeLinkMessage, IChromeLinkService, IChromeLinkState } from '../common/chromeLink.js';

/** No hello within this time: the connection is closed. */
const HELLO_TIMEOUT_MS = 5000;
const LAUNCHER = 'start-from-chrome.sh';

export interface IChromeHostLaunch {
	readonly command: string;
	readonly args: readonly string[];
	readonly env: Readonly<Record<string, string>>;
}

/** The program and arguments that Chrome starts: the one of this AnyAgent, no other program (see mcpServeLaunch). */
export function chromeHostLaunch(appRoot: string, userDataPath: string): IChromeHostLaunch {
	const isDev = !!process.env['VSCODE_DEV'];
	return {
		command: process.execPath,
		args: [join(appRoot, 'out', 'cli.js'), ...(isDev ? [appRoot] : []), '--user-data-dir', userDataPath, 'chrome-host'],
		env: { ELECTRON_RUN_AS_NODE: '1', ...(isDev ? { VSCODE_DEV: '1' } : {}) },
	};
}

/** Where Google Chrome of this user looks for programs (macOS). Tests give their own folder, never the real one. */
export function chromeHostsFolder(): string {
	return process.env['ANYAGENT_CHROME_HOSTS_FOLDER'] || join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts');
}

/**
 * CI-355: the socket the program that Chrome starts connects to. It is only open after the user clicked Connect, which is
 * remembered by the registration file itself. Only programs of the same user can read the secret. What passes is never logged.
 */
export class ChromeLinkMain extends Disposable implements IChromeLinkService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeState = this._register(new Emitter<IChromeLinkState>());
	readonly onDidChangeState = this._onDidChangeState.event;
	private readonly _onCDPMessage = this._register(new Emitter<object>());
	readonly onCDPMessage = this._onCDPMessage.event;

	private readonly _changes = new Sequencer();
	private readonly _folder: string;
	private readonly _file: string;
	private _server: Server | undefined;
	private readonly _sockets = new Set<Socket>();
	/** The extension that is connected (the first one, when Chrome runs with several profiles). */
	private _chrome: { readonly socket: Socket; extension: string } | undefined;

	constructor(
		userDataPath: string,
		hostsFolder: string,
		private readonly _launch: IChromeHostLaunch,
		private readonly _log: ILogService,
	) {
		super();
		this._folder = join(userDataPath, CHROME_LINK_FOLDER);
		this._file = join(hostsFolder, `${CHROME_HOST_NAME}.json`);
	}

	/** When AnyAgent starts: the connection is there again if the user had clicked Connect. */
	start(): Promise<void> {
		return this._changes.queue(async () => {
			if (await this._isRegistered()) {
				await this._open();
			}
		}).catch(error => this._log.error(`[ChromeLink] ${toErrorMessage(error)}`));
	}

	async getState(): Promise<IChromeLinkState> {
		return { isRegistered: await this._isRegistered(), file: this._file, ...(this._chrome?.extension ? { extension: this._chrome.extension } : {}) };
	}

	connect(): Promise<IChromeLinkState> {
		return this._changes.queue(async () => {
			const chrome = dirname(dirname(this._file));
			if (!await fs.stat(chrome).then(s => s.isDirectory(), () => false)) {
				throw new Error(`Google Chrome was not found on this computer. Install it, open it once and try again. (There is no folder ${chrome})`);
			}
			await this._open();
			await fs.mkdir(dirname(this._file), { recursive: true });
			await writeWhole(this._file, JSON.stringify({
				name: CHROME_HOST_NAME,
				description: 'AnyAgent: lets the AI work on the pages you give it',
				path: join(this._folder, LAUNCHER),
				type: 'stdio',
				allowed_origins: [CHROME_EXTENSION_ORIGIN]
			}, undefined, 2), 0o600);
			this._log.info(`[ChromeLink] registered in ${this._file}`);
			return this._changed();
		});
	}

	disconnect(): Promise<IChromeLinkState> {
		return this._changes.queue(async () => {
			// (one that another AnyAgent wrote is not ours to delete)
			if (await this._isRegistered()) {
				await fs.rm(this._file, { force: true });
			}
			if (this._chrome) {
				writeJsonLine(this._chrome.socket, { bye: true });
			}
			await this._close();
			await fs.rm(join(this._folder, LAUNCHER), { force: true });
			await fs.rmdir(this._folder).catch(() => { /* (it was never there) */ });
			this._log.info('[ChromeLink] disconnected, the registration file is deleted');
			return this._changed();
		});
	}

	async send(message: ChromeLinkMessage): Promise<void> {
		if (!this._chrome) {
			throw new Error('Chrome is not connected.');
		}
		writeJsonLine(this._chrome.socket, message);
	}

	override dispose(): void {
		this._changes.queue(() => this._close()).catch(() => { /* closing */ });
		super.dispose();
	}

	private async _isRegistered(): Promise<boolean> {
		try {
			return JSON.parse(await fs.readFile(this._file, 'utf8')).path === join(this._folder, LAUNCHER);
		} catch {
			return false;
		}
	}

	private async _changed(): Promise<IChromeLinkState> {
		const state = await this.getState();
		this._onDidChangeState.fire(state);
		return state;
	}

	private async _open(): Promise<void> {
		if (this._server || this._store.isDisposed) {
			return;
		}
		const socket = createRandomIPCHandle(), secret = randomBytes(32).toString('hex');
		const server = createServer(s => this._accept(s, secret));
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(socket, () => { server.off('error', reject); resolve(); });
		});
		server.on('error', error => this._log.error(`[ChromeLink] ${toErrorMessage(error)}`));
		this._server = server;
		await fs.chmod(socket, 0o600);
		await fs.mkdir(this._folder, { recursive: true, mode: 0o700 });
		await fs.chmod(this._folder, 0o700);
		// (each time: AnyAgent can have moved since)
		await writeWhole(join(this._folder, LAUNCHER), [
			'#!/bin/sh',
			'# Google Chrome starts AnyAgent with this for the AnyAgent extension. "Disconnect" in AnyAgent deletes it.',
			...Object.entries(this._launch.env).map(([k, v]) => `export ${k}=${quote(v)}`),
			'unset NODE_OPTIONS NODE_REPL_EXTERNAL_MODULE',
			`exec ${[this._launch.command, ...this._launch.args].map(quote).join(' ')} "$@"`,
			''
		].join('\n'), 0o700);
		await writeWhole(join(this._folder, CHROME_LINK_FILE), JSON.stringify({ socket, secret }), 0o600);
		this._log.info('[ChromeLink] waiting for Chrome');
	}

	private async _close(): Promise<void> {
		const server = this._server;
		this._server = undefined;
		if (server) {
			await fs.rm(join(this._folder, CHROME_LINK_FILE), { force: true });
			server.close();
		}
		this._sockets.forEach(s => s.end());
		this._chrome = undefined;
	}

	private _accept(socket: Socket, secret: string): void {
		let isIn = false;
		const timer = setTimeout(() => socket.destroy(), HELLO_TIMEOUT_MS);
		this._sockets.add(socket);
		socket.on('error', () => { /* 'close' follows */ });
		socket.on('close', () => {
			clearTimeout(timer);
			this._sockets.delete(socket);
			if (this._chrome?.socket === socket) {
				this._chrome = undefined;
				this._log.info('[ChromeLink] Chrome is gone');
				void this._changed();
			}
		});
		readJsonLines(socket, line => {
			if (!isRecord(line)) {
				return socket.destroy();
			}
			if (!isIn) {
				if (typeof line.hello !== 'string' || !isSame(line.hello, secret)) {
					this._log.warn('[ChromeLink] a connection without the right secret was refused');
					return socket.destroy();
				}
				if (this._chrome) {
					this._log.info('[ChromeLink] a second Chrome profile wanted to connect');
					return socket.destroy();
				}
				clearTimeout(timer);
				isIn = true;
				this._chrome = { socket, extension: '' };
				return writeJsonLine(socket, { ready: true });
			}
			if (this._chrome?.socket !== socket) {
				return;
			}
			if (isRecord(line.cdp)) {
				this._onCDPMessage.fire(line.cdp);
			} else if (typeof line.extension === 'string') {
				this._chrome.extension = line.extension.replace(/[^\d.]/g, '').slice(0, 20);
				this._log.info(`[ChromeLink] Chrome is connected, extension ${this._chrome.extension}`);
				void this._changed();
			}
		}, () => socket.destroy());
	}
}

/** Never half a file: who watches the folder sees it when it is complete. */
async function writeWhole(file: string, text: string, mode: number): Promise<void> {
	const part = `${file}.new`;
	await fs.rm(part, { force: true });
	await fs.writeFile(part, text, { mode, flag: 'wx' });
	await fs.rename(part, file);
}

const quote = (text: string) => `'${text.replaceAll('\'', `'\\''`)}'`;
