/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { BrowserMediaAction, IBrowserMediaState } from '../../../../platform/browserView/common/browserView.js';
import { PAGE_MEDIA } from '../../../../platform/browserView/common/pageMedia.js';
import { chromePageId, chromeTabOf, IChromeLinkService, IChromeLinkState, IChromePage, IChromeStepsService, isChromePage, WebPageSteps } from '../../../../platform/chromeLink/common/chromeLink.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WEB_BROWSER_SETTING } from '../common/webPages.js';
import { BuiltInWebPages, IWebPagesPlace, IWebPlacePage } from './webPagesPlace.js';

const NOT_CONNECTED = 'AnyAgent is not connected to Chrome. Tell the user: in AnyAgent open Settings > Web Browser and click Connect. Do not try another way.';
const NOT_THERE = 'Chrome is not connected now: it is closed, or the AnyAgent extension is missing or switched off in it. Tell the user: open Chrome and click the AnyAgent icon on the page you should work on. Do not try another way.';
const NO_PAGE = 'The user has given you no page in Chrome. Tell the user: open the page in Chrome and click the AnyAgent icon there once. Or, when the address is known, open it yourself with "url".';
const STOPPED = 'The user stopped you in Chrome.';

const MEDIA = `async (page, action) => {
	const all = await Promise.all(page.frames().map(f => Promise.race([f.evaluate(${PAGE_MEDIA}, action).catch(() => undefined), page.waitForTimeout(1500)])));
	return { count: all.reduce((n, f) => n + (f?.count ?? 0), 0), loud: all.some(f => f?.loud), ...(all[0] ? {} : { failed: true }) };
}`;
const MEDIA_SESSION = 'anyagent-web-media';

/** CI-355: the pages in the user's own Chrome: those the AI opened and those the user gave it. */
export class ChromeWebPages extends Disposable implements IWebPagesPlace {
	readonly inChrome = true;
	// (Chrome lets everything go when the user clicks Cancel on its debugging bar)
	readonly keepsHeld = false;
	readonly steps: WebPageSteps;

	private pages: readonly IChromePage[] = [];
	private state: IChromeLinkState | undefined;
	private readonly ready: Promise<void>;
	/** The chats and cards that work in Chrome now; true: the user stopped them. */
	private readonly busy = new Map<string, boolean>();
	private readonly _onInput = this._register(new Emitter<string>());
	private readonly _onStopped = this._register(new Emitter<void>());

	constructor(
		@IChromeStepsService chrome: IChromeStepsService,
		@IChromeLinkService private readonly link: IChromeLinkService,
	) {
		super();
		this._register(link.onDidChangePages(pages => { this.pages = pages; }));
		this._register(link.onDidChangeState(state => { this.state = state; }));
		this._register(link.onEvent(e => {
			if (e.input !== undefined) {
				this._onInput.fire(chromePageId(e.input));
			}
			if (e.stopped) {
				[...this.busy.keys()].forEach(k => this.busy.set(k, true));
				this._onStopped.fire();
			}
		}));
		this.ready = Promise.all([link.getState(), link.getPages()]).then(([state, pages]) => {
			this.state ??= state;
			this.pages = this.pages.length ? this.pages : pages;
		}, () => undefined);

		/** Nothing that comes late begins to work in Chrome again after the user stopped it there. */
		const works = <T>(session: string, step: () => Promise<T>): Promise<T> => {
			if (this.busy.get(session)) {
				return Promise.reject(new Error(STOPPED));
			}
			this.busy.set(session, false);
			return step();
		};
		this.steps = {
			getSummary: (s, id) => works(s, () => chrome.getSummary(s, id)),
			invokeFunction: (s, id, fn, args, ms) => works(s, () => chrome.invokeFunction(s, id, fn, args, ms)),
			invokeFunctionAtOnce: <T>(s: string, id: string, fn: string, ...args: unknown[]) => works(s, () => chrome.invokeFunctionAtOnce<T>(s, id, fn, ...args)),
			replyToDialog: (s, id, accept, text) => works(s, () => chrome.replyToDialog(s, id, accept, text)),
			replyToFileChooser: (s, id, files) => works(s, () => chrome.replyToFileChooser(s, id, files)),
			isPageTracked: async () => true,
			startTrackingPage: async () => undefined,
			stopTrackingPage: async () => undefined,
			disposeSession: async session => {
				if (!this.busy.delete(session)) {
					return;
				}
				if (this.busy.size === 1 && this.busy.delete(MEDIA_SESSION)) {
					await chrome.disposeSession(MEDIA_SESSION);
				}
				await chrome.disposeSession(session);
			}
		};
	}

	private page(id: string): IChromePage | undefined {
		return isChromePage(id) ? this.pages.find(p => p.id === chromeTabOf(id)) : undefined;
	}

	async problem(): Promise<string | undefined> {
		await this.ready;
		return this.state?.extension ? undefined : this.state?.isRegistered ? NOT_THERE : NOT_CONNECTED;
	}

	noPage(): string | undefined {
		return NO_PAGE;
	}

	ids(): readonly string[] {
		return this.pages.map(p => chromePageId(p.id));
	}

	has(id: string): boolean {
		return !!this.page(id);
	}

	about(id: string): { readonly title: string; readonly url: string } {
		const page = this.page(id);
		return { title: page?.title ?? '', url: page?.url ?? '' };
	}

	isVisible(id: string): boolean {
		return !!this.page(id)?.visible;
	}

	front(): string | undefined {
		const page = this.pages.find(p => p.front);
		return page && chromePageId(page.id);
	}

	async resolve(id: string): Promise<IWebPlacePage | undefined> {
		return this.page(id) && {
			onDidUserInput: Event.map(Event.filter(this._onInput.event, i => i === id), () => undefined),
			whenLoaded: async () => {
				for (let i = 0; i < 100; i++) {
					const page = this.page(id);
					// (as in the built-in browser: a page with a video is never done with loading)
					if (!page || (page.url && (!page.loading || i >= (page.title ? 3 : 15)))) {
						return;
					}
					await timeout(100);
				}
			}
		};
	}

	async create(inFront: boolean): Promise<string> {
		return chromePageId(await this.link.ask({ do: 'open', on: inFront }) as number);
	}

	async show(id: string): Promise<void> {
		await this.link.ask({ do: 'show', tab: chromeTabOf(id) });
	}

	async close(id: string): Promise<void> {
		await this.link.ask({ do: 'close', tab: chromeTabOf(id) });
	}

	async media(id: string, action: BrowserMediaAction): Promise<IBrowserMediaState | undefined> {
		if (action === 'look' && !this.busy.size) {
			// (nobody works in Chrome: its debugging bar must not come up only to look)
			const loud = !!this.page(id)?.loud;
			return { count: loud ? 1 : 0, loud };
		}
		for (let i = 0; i < 30; i++) {
			try {
				return await this.steps.invokeFunctionAtOnce<IBrowserMediaState>(MEDIA_SESSION, id, MEDIA, action);
			} catch (err) {
				// (it is known there a moment later)
				if (!/Page ".*" not found/.test(String(err))) {
					throw err;
				}
				await timeout(100);
			}
		}
		return undefined;
	}

	async holdBoxes(id: string, on: boolean): Promise<string | undefined> {
		return await this.link.ask({ do: 'boxes', tab: chromeTabOf(id), on }) as string | undefined;
	}

	onOpened(handler: (id: string, parent: string) => boolean): IDisposable {
		return this.link.onEvent(e => {
			if (e.opened) {
				handler(chromePageId(e.opened.id), chromePageId(e.opened.parent));
			}
		});
	}

	onStopped(handler: () => void): IDisposable {
		return this._onStopped.event(handler);
	}
}

/**
 * The browser the user chose. Only its pages are there for the AI: no page of the other one is named, opened or worked on,
 * and nothing goes on in the other one when this one is closed.
 */
export class ChosenWebPages extends Disposable implements IWebPagesPlace {
	private readonly builtIn: BuiltInWebPages;
	private chrome: ChromeWebPages | undefined;
	private readonly onChrome: ((place: ChromeWebPages) => IDisposable)[] = [];
	readonly steps: WebPageSteps;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this.builtIn = instantiation.createInstance(BuiltInWebPages);
		const of = (id: string): WebPageSteps => isChromePage(id) ? this.inUserChrome().steps : this.builtIn.steps;
		this.steps = {
			getSummary: (s, id) => of(id).getSummary(s, id),
			invokeFunction: (s, id, fn, args, ms) => of(id).invokeFunction(s, id, fn, args, ms),
			invokeFunctionAtOnce: <T>(s: string, id: string, fn: string, ...args: unknown[]) => of(id).invokeFunctionAtOnce<T>(s, id, fn, ...args),
			replyToDialog: (s, id, accept, text) => of(id).replyToDialog(s, id, accept, text),
			replyToFileChooser: (s, id, files) => of(id).replyToFileChooser(s, id, files),
			isPageTracked: id => of(id).isPageTracked(id),
			startTrackingPage: id => of(id).startTrackingPage(id),
			stopTrackingPage: id => of(id).stopTrackingPage(id),
			disposeSession: async session => {
				await Promise.all([this.builtIn.steps.disposeSession(session), this.chrome?.steps.disposeSession(session)]);
			}
		};
	}

	/** Not before it is chosen: then nothing of Chrome is asked or listened to. */
	private inUserChrome(): ChromeWebPages {
		if (!this.chrome) {
			const chrome = this.chrome = this._register(this.instantiation.createInstance(ChromeWebPages));
			this.onChrome.forEach(listen => this._register(listen(chrome)));
		}
		return this.chrome;
	}

	get inChrome(): boolean {
		return isMacintosh && this.configuration.getValue(WEB_BROWSER_SETTING) === 'chrome';
	}

	get keepsHeld(): boolean {
		return this.place.keepsHeld;
	}

	private get place(): IWebPagesPlace {
		return this.inChrome ? this.inUserChrome() : this.builtIn;
	}

	private both(listen: (place: IWebPagesPlace) => IDisposable): IDisposable {
		const store = new DisposableStore();
		store.add(listen(this.builtIn));
		const add = (chrome: ChromeWebPages) => store.add(listen(chrome));
		this.onChrome.push(add);
		if (this.chrome) {
			add(this.chrome);
		}
		return store;
	}

	problem(): Promise<string | undefined> { return this.place.problem(); }
	noPage(): string | undefined { return this.place.noPage(); }
	ids(): readonly string[] { return this.place.ids(); }
	has(id: string): boolean { return this.place.has(id); }
	about(id: string): { readonly title: string; readonly url: string } { return this.place.about(id); }
	isVisible(id: string): boolean { return this.place.isVisible(id); }
	front(): string | undefined { return this.place.front(); }
	resolve(id: string): Promise<IWebPlacePage | undefined> { return this.place.resolve(id); }
	create(inFront: boolean): Promise<string> { return this.place.create(inFront); }
	show(id: string): Promise<void> { return this.place.show(id); }
	close(id: string): Promise<void> { return this.place.close(id); }
	media(id: string, action: BrowserMediaAction): Promise<IBrowserMediaState | undefined> { return this.place.media(id, action); }
	holdBoxes(id: string, on: boolean): Promise<string | undefined> { return this.place.holdBoxes(id, on); }
	onOpened(handler: (id: string, parent: string) => boolean): IDisposable { return this.both(place => place.onOpened(handler)); }
	onStopped(handler: () => void): IDisposable { return this.both(place => place.onStopped(handler)); }
}
