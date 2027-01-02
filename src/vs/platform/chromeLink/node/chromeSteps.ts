/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { IPCServer, IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IBrowserViewGroup } from '../../browserView/common/browserViewGroup.js';
import { CDPEvent, CDPRequest, CDPResponse, CDPTargetInfo } from '../../browserView/common/cdp/types.js';
import { PlaywrightService } from '../../browserView/node/playwrightService.js';
import { ILogService } from '../../log/common/log.js';
import { IAgentNetworkFilterService } from '../../networkFilter/common/networkFilterService.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { chromePageId, IChromeLinkService } from '../common/chromeLink.js';

const ONE = 'anyagent-chrome';
/** The commands of each connection have numbers of their own: a late answer to an earlier one is not taken for a new one. */
const IDS = 1_000_000_000;
const COMMANDS = ['getSummary', 'invokeFunction', 'invokeFunctionAtOnce', 'replyToDialog', 'replyToFileChooser'] as const;

/** The user's Chrome as Playwright sees it: a browser that has only the pages that are AnyAgent's. */
export class ChromePages extends Disposable implements IBrowserViewGroup {
	private static last = 0;

	readonly id = ONE;
	// (each page names its tab itself, see `browserViewId` below)
	readonly onDidAddView = Event.None;
	readonly onDidRemoveView = Event.None;
	readonly onDidDestroy = Event.None;
	private readonly _onCDPMessage = this._register(new Emitter<CDPResponse | CDPEvent>());
	readonly onCDPMessage = this._onCDPMessage.event;
	private readonly first = (++ChromePages.last % 1_000_000) * IDS;
	private isStarted = false;

	constructor(private readonly link: IChromeLinkService) {
		super();
		this._register(link.onCDPMessage(message => this.receive(message as CDPResponse | CDPEvent)));
	}

	async addView(): Promise<void> { }
	async removeView(): Promise<void> { }

	async sendCDPMessage(message: CDPRequest): Promise<void> {
		try {
			await this.link.send({ cdp: { ...message, id: message.id + this.first } });
		} catch (error) {
			if (!this._store.isDisposed) {
				this._onCDPMessage.fire({ id: message.id, sessionId: message.sessionId, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
			}
		}
	}

	private receive(message: CDPResponse | CDPEvent): void {
		const { id } = message as CDPResponse;
		if (id !== undefined) {
			if (id > this.first && id < this.first + IDS) {
				this.isStarted = true;
				this._onCDPMessage.fire({ ...message as CDPResponse, id: id - this.first });
			}
			return;
		}
		if (!this.isStarted) {
			return;
		}
		const event = message as CDPEvent, info = (event.params as { targetInfo?: CDPTargetInfo & { tabId?: number } } | undefined)?.targetInfo;
		this._onCDPMessage.fire(event.method === 'Target.attachedToTarget' && info?.tabId !== undefined
			? { ...event, params: { ...event.params as object, targetInfo: { ...info, browserViewId: chromePageId(info.tabId) } } }
			: event);
	}

	override dispose(): void {
		if (!this._store.isDisposed) {
			this.link.send({ idle: true }).catch(() => { /* Chrome is closed */ });
		}
		super.dispose();
	}
}

/**
 * CI-355: the steps in the user's Chrome, for all windows. Chrome lets only one work on a tab at a time, so all chats and
 * cards share one connection of Playwright. It is there while one of them works: when the last one is done, or its window is
 * closed, Chrome takes its debugging bar away.
 */
export class ChromeStepsChannel extends Disposable implements IServerChannel<string> {
	private readonly playwright: PlaywrightService;
	/** Who works now: the chats and cards of each window. */
	private readonly busy = new Map<string, Set<string>>();

	constructor(
		server: IPCServer<string>,
		link: IChromeLinkService,
		log: ILogService,
		networkFilter: IAgentNetworkFilterService,
		telemetry: ITelemetryService,
	) {
		super();
		this.playwright = this._register(new PlaywrightService(0, { createGroup: async () => new ChromePages(link) }, log, networkFilter, telemetry));
		this._register(server.onDidRemoveConnection(c => {
			if (this.busy.delete(c.ctx)) {
				void this.rest();
			}
		}));
		// (what is under way then ends with an error instead of waiting for ever)
		this._register(link.onEvent(e => {
			if (e.gone || e.stopped) {
				this.busy.clear();
				void this.rest();
			}
		}));
	}

	listen<T>(_ctx: string, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(ctx: string, command: string, arg?: unknown): Promise<T> {
		const args = Array.isArray(arg) ? arg : [];
		switch (command) {
			// (a page is followed from the moment it is AnyAgent's)
			case 'isPageTracked': return true as T;
			case 'startTrackingPage':
			case 'stopTrackingPage': return undefined as T;
			case 'disposeSession': {
				const mine = this.busy.get(ctx);
				mine?.delete(String(args[0]));
				if (mine && !mine.size) {
					this.busy.delete(ctx);
				}
				await this.rest();
				return undefined as T;
			}
		}
		const name = COMMANDS.find(c => c === command);
		if (!name) {
			throw new Error(`Method not found: ${command}`);
		}
		const mine = this.busy.get(ctx) ?? new Set<string>();
		this.busy.set(ctx, mine.add(String(args[0])));
		try {
			return await (this.playwright[name] as (...a: unknown[]) => Promise<T>)(ONE, ...args.slice(1));
		} finally {
			// (it can have been connecting while the last one ended)
			await this.rest();
		}
	}

	private async rest(): Promise<void> {
		if (!this.busy.size) {
			await this.playwright.disposeSession(ONE);
		}
	}
}
