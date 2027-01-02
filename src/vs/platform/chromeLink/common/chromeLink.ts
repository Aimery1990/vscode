/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/*
 * CI-355: AnyAgent and the user's own Chrome. Chrome starts `anyagent chrome-host` for our extension (native messaging: no
 * network port), which passes the messages on to the running AnyAgent over a local socket. The main process owns the socket.
 */

export const CHROME_LINK_CHANNEL = 'anyagentChromeLink';

/** The name our extension asks Chrome for. Also the name of the registration file. */
export const CHROME_HOST_NAME = 'com.urbay.anyagent';
/** It follows from "key" in ChromeExt/static/manifest.json. Chrome lets no other extension in. */
export const CHROME_EXTENSION_ORIGIN = 'chrome-extension://cdfdhnoaabebmcbbliioofakndkndlcg/';

/** In the user data folder, only for this: where the running app listens, and what Chrome starts. */
export const CHROME_LINK_FOLDER = 'anyagent-chrome';
export const CHROME_LINK_FILE = 'link.json';

export interface IChromeLinkState {
	/** The registration file of this AnyAgent is there: the user clicked Connect. */
	readonly isRegistered: boolean;
	/** The whole path of the registration file. */
	readonly file: string;
	/** The version of the extension that is connected now. */
	readonly extension?: string;
}

/** To the extension: a CDP message, or: nothing works on the pages now (then Chrome takes its debugging bar away). */
export type ChromeLinkMessage = { readonly cdp: object } | { readonly idle: true };

export const IChromeLinkService = createDecorator<IChromeLinkService>('anyagentChromeLinkService');

export interface IChromeLinkService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeState: Event<IChromeLinkState>;
	/** A CDP message from the extension. */
	readonly onCDPMessage: Event<object>;
	getState(): Promise<IChromeLinkState>;
	/** Only after a click of the user: writes the registration file. */
	connect(): Promise<IChromeLinkState>;
	/** Deletes the registration file; the extension gives the pages back. */
	disconnect(): Promise<IChromeLinkState>;
	send(message: ChromeLinkMessage): Promise<void>;
}
