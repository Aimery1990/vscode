/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import type { IPlaywrightService } from '../../browserView/common/playwrightService.js';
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
	/** The folder to choose in Chrome for "Load unpacked". */
	readonly folder: string;
	/** The version of the extension in this folder; undefined: it is not there. */
	readonly folderVersion?: string;
}

/** To the extension: a CDP message, or: nothing works on the pages now (then Chrome takes its debugging bar away). */
export type ChromeLinkMessage = { readonly cdp: object } | { readonly idle: true };

/** A page in the user's Chrome that is AnyAgent's: the AI opened it or the user gave it. Nothing is known of other tabs. */
export interface IChromePage {
	readonly id: number;
	readonly title: string;
	readonly url: string;
	/** In front in its window. */
	readonly visible: boolean;
	/** ... and that window is the one the user used last. */
	readonly front: boolean;
	readonly loading: boolean;
	/** It can be heard. */
	readonly loud: boolean;
}

/** One of these happened in Chrome. */
export interface IChromeLinkEvent {
	/** The page `parent` opened the page `id`. */
	readonly opened?: { readonly id: number; readonly parent: number };
	/** The user clicked or pressed a key on this page. */
	readonly input?: number;
	/** The user clicked Cancel on Chrome's debugging bar. */
	readonly stopped?: true;
	/** This Chrome is no longer connected, or another profile took its place. */
	readonly gone?: true;
}

/** What is asked of the extension besides the steps on a page. `boxes`: see IWebPagesPlace.holdBoxes. */
export type ChromeLinkRequest = { readonly do: 'open'; readonly on: boolean } | { readonly do: 'show' | 'close'; readonly tab: number } | { readonly do: 'boxes'; readonly tab: number; readonly on: boolean };

export const IChromeLinkService = createDecorator<IChromeLinkService>('anyagentChromeLinkService');

export interface IChromeLinkService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeState: Event<IChromeLinkState>;
	/** A CDP message from the extension. */
	readonly onCDPMessage: Event<object>;
	/** The pages, each time something about them changes. */
	readonly onDidChangePages: Event<readonly IChromePage[]>;
	readonly onEvent: Event<IChromeLinkEvent>;
	getState(): Promise<IChromeLinkState>;
	getPages(): Promise<readonly IChromePage[]>;
	/** Only after a click of the user: writes the registration file. */
	connect(): Promise<IChromeLinkState>;
	/** Deletes the registration file; the extension gives the pages back. */
	disconnect(): Promise<IChromeLinkState>;
	send(message: ChromeLinkMessage): Promise<void>;
	ask(request: ChromeLinkRequest): Promise<unknown>;
}

export const CHROME_STEPS_CHANNEL = 'anyagentChromeSteps';

/** The part of Playwright the steps of an AI use. */
export type WebPageSteps = Pick<IPlaywrightService, 'getSummary' | 'invokeFunction' | 'invokeFunctionAtOnce' | 'replyToDialog' | 'replyToFileChooser' | 'isPageTracked' | 'startTrackingPage' | 'stopTrackingPage' | 'disposeSession'>;

export const IChromeStepsService = createDecorator<IChromeStepsService>('anyagentChromeStepsService');

/** The same steps as in the built-in browser, in the user's Chrome. The id of a page is `chromePageId` of its tab. */
export interface IChromeStepsService extends WebPageSteps {
	readonly _serviceBrand: undefined;
}

const PAGE = 'chrome-';
export const chromePageId = (tab: number): string => `${PAGE}${tab}`;
export const isChromePage = (id: string): boolean => id.startsWith(PAGE);
export const chromeTabOf = (id: string): number => Number(id.slice(PAGE.length));
