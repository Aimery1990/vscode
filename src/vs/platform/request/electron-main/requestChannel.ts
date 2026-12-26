/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { BrowserWindow, session } from 'electron';
import { streamToBuffer, VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IHeaders, IRequestOptions } from '../../../base/parts/request/common/request.js';
import { LIVE_REQUEST, liveRequest } from '../common/liveRequest.js';
import { AuthInfo, IRequestService } from '../common/request.js';

type RequestResponse = [
	{
		headers: IHeaders;
		statusCode?: number;
	},
	VSBuffer
];

export class ElectronRequestChannel implements IServerChannel {

	constructor(private readonly service: IRequestService) { }

	listen<T>(context: unknown, event: string, arg?: unknown): Event<T> {
		if (event === LIVE_REQUEST) {
			const options = ((arg as unknown[])?.[0] || {}) as IRequestOptions;
			const window = BrowserWindow.fromId(Number(/^window:(\d+)$/.exec(String(context))?.[1] ?? -1))?.webContents;
			const gone = window ? Event.any<unknown>(Event.fromNodeEventEmitter(window, 'render-process-gone'), Event.fromNodeEventEmitter(window, 'destroyed')) : undefined;
			return liveRequest(async token => {
				if (!options.ownConnection) {
					await this.addCookies(options);
				}
				return this.service.request({ ...options, endsReply: true }, token);
			}, gone) as Event<T>;
		}
		throw new Error('Invalid listen');
	}

	call<T>(context: unknown, command: string, arg?: unknown, token: CancellationToken = CancellationToken.None): Promise<T> {
		return this.doCall(command, arg as unknown[], token) as Promise<T>;
	}

	/** The cookies the user's browser has for the address. */
	private async addCookies(options: IRequestOptions): Promise<void> {
		if (options && options.url) {
			try {
				// Retrieve session cookies from integrated browser (persist:vscode-browser) and default session
				const partitionSession = session.fromPartition('persist:vscode-browser');
				const [pCookies, dCookies] = await Promise.all([
					partitionSession.cookies.get({ url: options.url }).catch(() => []),
					session.defaultSession.cookies.get({ url: options.url }).catch(() => [])
				]);

				const cookieMap = new Map<string, string>();
				for (const c of dCookies) {
					if (c && c.name && c.value) {
						cookieMap.set(c.name, c.value);
					}
				}
				for (const c of pCookies) {
					if (c && c.name && c.value) {
						cookieMap.set(c.name, c.value);
					}
				}

				if (cookieMap.size > 0) {
					options.headers = options.headers || {};
					if (!options.headers['Cookie']) {
						options.headers['Cookie'] = Array.from(cookieMap.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
					}
					if (cookieMap.has('JSESSIONID') && !options.headers['csrf-token']) {
						options.headers['csrf-token'] = cookieMap.get('JSESSIONID')!.replace(/^"|"$/g, '');
					}
				}
			} catch {
				// Cookie extraction failed, proceed with normal request
			}
		}
	}

	private async doCall(command: string, args: unknown[], token: CancellationToken): Promise<unknown> {
		switch (command) {
			case 'request': {
				const options = (args[0] || {}) as IRequestOptions;
				await this.addCookies(options);
				const { res, stream } = await this.service.request(options, token);
				const buffer = await streamToBuffer(stream);
				return <RequestResponse>[{ statusCode: res.statusCode, headers: res.headers }, buffer];
			}
			case 'resolveProxy': return this.service.resolveProxy(args[0] as string);
			case 'lookupAuthorization': return this.service.lookupAuthorization(args[0] as AuthInfo);
			case 'lookupKerberosAuthorization': return this.service.lookupKerberosAuthorization(args[0] as string);
			case 'loadCertificates': return this.service.loadCertificates();
		}
		throw new Error('Invalid call');
	}
}
