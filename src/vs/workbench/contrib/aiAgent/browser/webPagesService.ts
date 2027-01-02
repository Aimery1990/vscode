/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { disposableWindowInterval } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { raceTimeout, SequencerByKey, timeout } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { BrowserMediaAction, IBrowserMediaState } from '../../../../platform/browserView/common/browserView.js';
import { WebPageSteps } from '../../../../platform/chromeLink/common/chromeLink.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { INotRun } from '../common/notRun.js';
import { IPermissionAnswer, IPermissionRequest, isAllowAnswer, PermissionAsker, refusedRun } from '../common/permissionRequest.js';
import {
	boxText, dialogOf, fitPage, hideSecrets, isAddressFromPage, IWaitingRequest, IWebTab, notSentText, openPagesLine, WEB_CLICK_TOOL, WEB_DIALOG_TOOL, WEB_GO_TOOL, WEB_KEY_TOOL, WEB_KEYS, WEB_MEDIA_TOOL, WEB_OPEN_TOOL, WEB_READ_TOOL, WEB_SELECT_TOOL, WEB_TYPE_TOOL,
	webAddressRequest, webPageName, webRiskRequest, webSecretRequest, webSendRequest, webTookOverRequest, webUseFacts, webUseRequest
} from '../common/webPages.js';
import { DROP_NO_MORE, DROP_REQUESTS, END_HOLD, FREE_REQUESTS, HIDE_ARROW, HOLD_REQUESTS, IS_ALIVE, KEEP_HOLDING, NOTHING_SENT, READ_ELEMENT, READ_SECRETS, SETTLE, SHOW_ARROW, STEPS, WAITING_REQUESTS } from '../common/webPageScripts.js';
import { dialogRiskOf, IWebElementFacts, riskOfAddress, sendsOwnCode, signsIn, WebRisk, webRiskOf } from '../common/webRisk.js';
import { IWebRule, savedNameOf, webRuleLine } from '../common/webRules.js';
import { permissionRequests } from './permissionRequests.js';
import { ChosenWebPages } from './webPagesChrome.js';
import { IWebPagesPlace } from './webPagesPlace.js';
import { IWebRulesService } from './webRulesService.js';

export const IWebPagesService = createDecorator<IWebPagesService>('anyagentWebPagesService');

export interface IWebRun {
	readonly text: string;
	readonly isError?: boolean;
	readonly notRun?: INotRun;
	/** The call was for a password, a code or a card number: what the AI wrote as its text is not kept. */
	readonly secret?: boolean;
}

export interface IWebCall {
	/** The chat or the card: it has one page at a time. */
	readonly key: string;
	readonly name: string;
	readonly args: Record<string, unknown>;
	readonly token: CancellationToken;
	readonly asker: PermissionAsker;
	/** Its name in a request. */
	readonly who: string;
	/** What the user (or the card) wrote, to tell the user's addresses from those of a page. */
	readonly userWords: string;
	/** Shows the request and waits; undefined: nobody can be asked, so nothing that needs an OK runs. */
	readonly ask?: (request: IPermissionRequest) => Promise<IPermissionAnswer>;
	/** The user sits at this computer and asked for it now: the page comes to the front. */
	readonly inFront?: boolean;
	/** "Use web pages" is ticked on the card. */
	readonly ticked: boolean;
	/** A card without "Use web pages": the request for it, and what its answer stores. */
	readonly unticked?: { request(): IPermissionRequest; allowed(request: IPermissionRequest, answer: IPermissionAnswer): Promise<void> };
}

/**
 * CI-322: the work of an AI on a web page that is open in AnyAgent. What it may do and what asks is in webPages.ts and
 * webRisk.ts; here the pages are opened, the questions asked and the steps done. An AI has only the page it opened or the
 * user gave it: no call names a page, and other tabs are never told to it.
 */
export interface IWebPagesService {
	readonly _serviceBrand: undefined;
	/** CI-355: the user chose to have the AI work in Chrome instead of the tabs of AnyAgent. */
	readonly inChrome: boolean;
	/** One step. Never throws; the steps of one chat or card run one after the other. */
	run(call: IWebCall): Promise<IWebRun>;
	/** The answer or the run is over: the AI's arrow goes, and what the user does on the page is no longer the AI's business. */
	end(key: string, arrowStaysMs?: number): Promise<void>;
	/** The message boxes that are still open get Cancel; gives what to tell the user about them ('' without any). */
	closeBoxes(key: string): Promise<string>;
	/** Whether a chat has a page it works on (then its tools are sent from the start). */
	hasPage(key: string): boolean;
	/** Whether a web page is on the screen. */
	isPageOnScreen(): boolean;
	/** CI-344: the page the user looks at becomes the one the chat works on; gives its name, or undefined when no web page is in front. */
	lookAtFront(key: string): string | undefined;
	/** The page this chat works on now, as its title and site; undefined: none. */
	pageName(key: string): string | undefined;
	/** CI-352: all web pages that are open and which of them play, as a line for the AI ('' when there is nothing to say). */
	openPages(key: string): Promise<string>;
}

/** What an AI does on web pages. */
interface IWork {
	/** The tabs, the one it works on last. */
	readonly tabs: string[];
	/** The tabs the user opened. */
	readonly ofUser: Set<string>;
	/** A tab or window that a page opened, and that page. */
	readonly openedBy: Map<string, string>;
	/** This chat (or this run of a card) may use web pages. */
	allowed: boolean;
	ofCard: boolean;
	/** The AI works now (an answer or a run is on its way). */
	active: boolean;
	/** CI-355: the user clicked Cancel on Chrome's debugging bar: no further step in this answer or run. */
	stopped?: boolean;
	/** The user did something on the page; `mute`: the user was asked to do it. */
	touched: boolean;
	mute: boolean;
	/** The request open now that a click or a key on the page holds. */
	waiting?: string;
	/** What stood in the fields for passwords, codes and card numbers in this answer or run. */
	readonly secrets: Set<string>;
	/** The texts of the pages of this chat or run (the newest). */
	seen: string;
	/** The tab whose text the AI got last: the refs it has are of that one. */
	told?: string;
	/** The message box that is open. */
	dialog?: string;
	/** The kind the user allowed with the last step. */
	lastRisk?: WebRisk;
	/** The kinds the user allowed with this step: what the page sends of them needs no second question. */
	kinds: Set<WebRisk>;
	/** The tab whose requests wait for the user when they order, pay, send, publish or delete (only while the AI does a step). */
	holds?: string;
	/** CI-355: this the user allowed, but it was not sent yet: the next time it goes without a question. */
	owed?: string;
	/** CI-355: whether what the step is done on is still there, the same; undefined: the step cannot be done a second time. */
	isSame?: () => Promise<boolean>;
	/** A step is under way. */
	inStep?: boolean;
	/** The tabs whose message boxes wait for the AI. */
	readonly boxes: Set<string>;
	/** AnyAgent answered Cancel: what the page sends then is not the user's. */
	isCancelled?: boolean;
	/** The part of the window that listens to the pages. */
	readonly listeners: Map<string, DisposableStore>;
}

const SEEN_MAX = 300_000;
const STOPPED_IN_CHROME = 'The user stopped you: Cancel was clicked in Chrome. Do no further step on web pages and do not try again. Say what is done and what is not.';
const STOPPED = 'The run was stopped. What this step was asked to do on the page may be done or not.';

type WebElement = IWebElementFacts & { readonly secret: boolean; readonly field?: string };

export class WebPagesService extends Disposable implements IWebPagesService {
	declare readonly _serviceBrand: undefined;

	private readonly place: IWebPagesPlace;
	private readonly playwright: WebPageSteps;
	private readonly works = new Map<string, IWork>();
	private readonly steps = new SequencerByKey<string>();

	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@IWebRulesService private readonly rules: IWebRulesService,
	) {
		super();
		this.place = this._register(instantiation.createInstance(ChosenWebPages));
		this.playwright = this.place.steps;
		this._register(this.place.onStopped(() => this.works.forEach(w => { w.stopped = w.active; })));
		// a click that opens a new tab: the AI goes on there
		this._register(this.place.onOpened((id, parent) => {
			const work = [...this.works.values()].find(w => w.active && w.tabs.at(-1) === parent);
			if (!work) {
				// CI-342: the page of a chat opened a window while the AI did nothing (the user clicked, or it came late): the chat's next step is in it
				for (const w of this.works.values()) {
					if (!w.active && !w.ofCard && this.pageOf(w) === parent) {
						w.tabs.push(id);
						w.openedBy.set(id, parent);
					}
				}
				return true;
			}
			work.tabs.push(id);
			work.openedBy.set(id, parent);
			// (the user looks at something else: the new tab does not come to the front)
			return this.place.isVisible(parent);
		}));
		this._register(toDisposable(() => this.works.forEach(w => w.listeners.forEach(l => l.dispose()))));
	}

	get inChrome(): boolean {
		return this.place.inChrome;
	}

	hasPage(key: string): boolean {
		const work = this.works.get(key);
		return !!work && !!this.pageOf(work);
	}

	isPageOnScreen(): boolean {
		return this.place.ids().some(id => this.place.isVisible(id) && /^https?:/.test(this.about(id).url));
	}

	lookAtFront(key: string): string | undefined {
		const id = this.place.front();
		if (!id || !/^https?:/.test(this.about(id).url)) {
			return undefined;
		}
		const work = this.workOf(key), now = this.pageOf(work);
		if (now && now !== id && work.openedBy.get(now) === id && this.place.isVisible(now)) {
			// (a small window this page opened still stands before it; he talks or types in the main window)
			work.touched = false;
			return webPageName(this.about(now));
		}
		if (now !== id) {
			const own = work.tabs.indexOf(id);
			if (own >= 0) {
				work.tabs.splice(own, 1);
			} else {
				work.ofUser.add(id);
			}
			work.tabs.push(id);
			work.dialog = undefined;
		}
		// (he says what to do next: nobody has to ask him whether to go on)
		work.touched = false;
		return webPageName(this.about(id));
	}

	pageName(key: string): string | undefined {
		const work = this.works.get(key), id = work && this.pageOf(work);
		return id ? webPageName(this.about(id)) : undefined;
	}

	private readonly numbers = new Map<string, number>();
	private lastPaused: string | undefined;

	/** The web pages that are open; a page keeps its number until it is closed. */
	private openIds(): string[] {
		const ids = this.place.ids().filter(id => /^https?:/.test(this.about(id).url));
		ids.forEach(id => { if (!this.numbers.has(id)) { this.numbers.set(id, Math.max(0, ...this.numbers.values()) + 1); } });
		return ids;
	}

	private async media(id: string, action: BrowserMediaAction): Promise<IBrowserMediaState> {
		return await this.place.media(id, action).catch(() => undefined) ?? { count: 0, loud: false, failed: true };
	}

	async openPages(key: string): Promise<string> {
		const work = this.works.get(key), here = work && this.pageOf(work);
		return openPagesLine(await Promise.all(this.openIds().map(async id => {
			const { count, loud } = await this.media(id, 'look');
			return { n: this.numbers.get(id)!, name: webPageName(this.about(id)), isHere: id === here, ...(loud ? { plays: 'loud' as const } : count ? { plays: 'silent' as const } : {}) };
		})));
	}

	/** CI-352: pause or play. A card only reaches its own pages. */
	private async playOrPause(call: IWebCall, work: IWork): Promise<IWebRun> {
		const { action, page } = call.args, open = this.openIds().filter(id => call.asker === 'central' || work.tabs.includes(id));
		const named = typeof page === 'number' ? open.filter(id => this.numbers.get(id) === page) : undefined;
		if (named && !named.length) {
			return failed(`There is no open page ${page}. ${await this.openPages(call.key)}`);
		}
		const names = (ids: readonly string[]) => ids.map(id => webPageName(this.about(id))).join('; ');
		if (action === 'play') {
			const here = this.pageOf(work), ids = named ?? [...new Set([here, this.lastPaused])].filter((id): id is string => !!id && open.includes(id));
			for (const id of ids) {
				if ((await this.media(id, 'play')).count) {
					await timeout(500);
					const is = await this.media(id, 'look');
					return is.count ? { text: `Plays now: ${names([id])}.` } : failed(`It was started on ${names([id])}, but the page stopped it again. Use the play button of the page.`);
				}
			}
			return failed('There is no video or sound on the page that can be played. Look at the page for a play button.');
		}
		if (action !== 'pause') {
			return failed('"action" must be pause or play.');
		}
		const pause = async (how: BrowserMediaAction) => (await Promise.all((named ?? open).map(async id => ({ id, r: await this.media(id, how) })))).filter(x => x.r.count).map(x => x.id);
		let done = named ? [] : await pause('pause_loud');
		if (!done.length) {
			done = await pause('pause');
		}
		this.lastPaused = done.at(-1) ?? this.lastPaused;
		await timeout(500);
		const still: string[] = [];
		for (const id of named ?? open) {
			const is = await this.media(id, 'look');
			if (done.includes(id) ? is.count > 0 && is.loud : is.loud) {
				still.push(id);
			}
		}
		const text = done.length ? `Paused: ${names(done)}.` : 'No video or sound was playing that could be paused.';
		return still.length ? failed(`${text} Still to be heard: ${names(still)}. ${WEB_GO_TOOL} with close_page ends it, when the user wants that.`) : { text };
	}

	run(call: IWebCall): Promise<IWebRun> {
		return this.steps.queue(call.key, async () => {
			const work = this.workOf(call.key);
			if (call.token.isCancellationRequested) {
				return failed(STOPPED);
			}
			work.active = true;
			work.ofCard = call.asker === 'card';
			try {
				const problem = work.stopped ? undefined : await this.place.problem();
				const r = problem ? failed(problem) : work.stopped ? undefined : await this.step(call, work);
				// (the answer of a step that the user stopped is about a page that is no longer there for the AI)
				return !r || work.stopped ? stoppedInChrome() : r;
			} catch (err) {
				return work.stopped ? stoppedInChrome() : failed(call.token.isCancellationRequested ? STOPPED : hideSecrets(err instanceof Error ? err.message : String(err), [...work.secrets]));
			} finally {
				if (!work.active && !work.holds) {
					// (it was ended while this step was still on its way)
					await this.playwright.disposeSession(sessionOf(call.key)).catch(() => undefined);
				}
			}
		});
	}

	async closeBoxes(key: string): Promise<string> {
		const work = this.works.get(key);
		return work ? (await Promise.all([...work.boxes].map(id => this.closeBox(work, id)))).filter(t => t).join('\n') : '';
	}

	private async closeBox(work: IWork, id: string): Promise<string> {
		if (!work.boxes.delete(id)) {
			return '';
		}
		const page = this.about(id);
		work.isCancelled = true;
		const message = await this.place.holdBoxes(id, false).catch(() => undefined);
		return message === undefined ? '' : boxText(page, message, 'closed');
	}

	async end(key: string, arrowStaysMs = 0): Promise<void> {
		const work = this.works.get(key);
		if (!work?.active) {
			return;
		}
		work.active = false;
		work.stopped = false;
		work.owed = undefined;
		await this.closeBoxes(key);
		// ("Allow once" on a card is for its run, in Agent Central for the chat)
		work.allowed &&= !work.ofCard;
		work.touched = false;
		work.dialog = undefined;
		work.lastRisk = undefined;
		work.secrets.clear();
		work.listeners.forEach(l => l.dispose());
		work.listeners.clear();
		if (work.holds) {
			// (a message box is open: the page is left when it is answered, else what it sends then would wait for ever)
			return;
		}
		await this.leave(key, work, arrowStaysMs);
	}

	private async leave(key: string, work: IWork, arrowStaysMs = 0): Promise<void> {
		const id = this.pageOf(work);
		if (id) {
			// (it does not wait for a page that does not answer)
			await Promise.race([this.playwright.invokeFunctionAtOnce(sessionOf(key), id, HIDE_ARROW, arrowStaysMs).catch(() => undefined), timeout(2000)]);
		}
		if (work.active) {
			return;
		}
		await Promise.all(work.tabs.filter(t => ![...this.works.values()].some(w => w !== work && w.active && w.tabs.includes(t))).map(t => this.playwright.stopTrackingPage(t).catch(() => undefined)));
		await this.playwright.disposeSession(sessionOf(key)).catch(() => undefined);
	}

	private workOf(key: string): IWork {
		let work = this.works.get(key);
		if (!work) {
			work = { tabs: [], ofUser: new Set(), openedBy: new Map(), allowed: false, ofCard: false, active: false, touched: false, mute: false, secrets: new Set(), kinds: new Set(), seen: '', boxes: new Set(), listeners: new Map() };
			this.works.set(key, work);
		}
		return work;
	}

	/** The tab the AI works on; closed ones are forgotten. */
	private pageOf(work: IWork): string | undefined {
		while (work.tabs.length && !this.place.has(work.tabs[work.tabs.length - 1])) {
			const gone = work.tabs.pop()!;
			work.ofUser.delete(gone);
			work.listeners.get(gone)?.dispose();
			work.listeners.delete(gone);
		}
		return work.tabs.at(-1);
	}

	private about(id: string): { readonly title: string; readonly url: string } {
		return this.place.about(id);
	}

	private async step(call: IWebCall, work: IWork): Promise<IWebRun> {
		const { name, args, token } = call;
		work.isSame = undefined;
		const text = (k: string) => typeof args[k] === 'string' ? args[k] as string : '';
		const base = () => ({ id: generateUuid(), key: call.key, asker: call.asker, who: call.who, tool: name, args });
		/** Asks; undefined: allowed. */
		const refused = async (request: IPermissionRequest, onAnswer?: (a: IPermissionAnswer) => Promise<void> | void): Promise<IWebRun | undefined> => {
			if (!call.ask) {
				return { ...failed(`Not run: this needs the user (${request.label}), and nobody can be asked here.`), notRun: { by: 'setting' } };
			}
			work.waiting = request.id;
			const a = await call.ask(request).finally(() => { work.waiting = undefined; });
			if (!isAllowAnswer(a) || token.isCancellationRequested) {
				const r = refusedRun(request, isAllowAnswer(a) ? { answer: 'cancelled' } : a);
				return { text: r.text, isError: true, ...(r.notRun ? { notRun: r.notRun } : {}) };
			}
			await onAnswer?.(a);
			return undefined;
		};
		/** CI-351: whether a rule of the user for the site of this page allows this step; then it is noted and nobody is asked. */
		const byRule = async (url: string, risk: WebRisk, what: string): Promise<boolean> => {
			const rule = (await this.rules.rulesFor(url)).find(r => r.may.includes(risk));
			if (rule) {
				this.rules.used(rule.site, hideSecrets(what, [...work.secrets]));
			}
			return !!rule;
		};
		/** The first use of a card without "Use web pages": asks; undefined: allowed. In Agent Central the words of the user are the OK (CI-350). */
		const mayUse = async (url: string): Promise<IWebRun | undefined> => {
			if (work.allowed || call.ticked || call.asker === 'central' || (await this.rules.rulesFor(url)).length) {
				return undefined;
			}
			const request = call.unticked ? { ...call.unticked.request(), web: webUseFacts(url) } : webUseRequest(base(), { url });
			const no = await refused(request, a => call.unticked?.allowed(request, a));
			work.allowed = !no;
			return no;
		};

		// CI-354: in Agent Central both work on the page: what the user does there takes nothing away from the AI (an element that is gone is said by the step)
		const isShared = call.asker === 'central';
		work.touched &&= !isShared;
		if (name === WEB_OPEN_TOOL) {
			if (!text('url').trim()) {
				return this.useOpenPage(call, work, base, refused);
			}
			const url = URL.parse(text('url').trim());
			if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
				return failed('"url" must be a whole address that begins with http:// or https:// (without a name and password in it).');
			}
			const notAllowed = await mayUse(url.href);
			if (notAllowed) {
				return notAllowed;
			}
			const now = this.pageOf(work);
			if (now && work.touched) {
				return await this.tookOver(call, work, now, base, refused) ?? failed('This was not done. Call it again when it is still needed.');
			}
			if (call.asker !== 'central' && isAddressFromPage(url.href, { current: now ? this.about(now).url : '', words: call.userWords, seen: work.seen })) {
				const no = await refused(webAddressRequest(base(), url.href));
				if (no) {
					return no;
				}
			}
			const risk = riskOfAddress(url.href);
			if (risk && !await byRule(url.href, risk, `Open ${url.href}`)) {
				const no = await refused(webRiskRequest(base(), risk, { title: '', url: url.href }, `Open ${url.href.slice(0, 200)}`, url.href));
				if (no) {
					return no;
				}
			}
			let id = now && !work.ofUser.has(now) ? now : await this.newTab(work, !!call.inFront);
			await this.follow(call.key, work, id);
			if (id === now && !await this.stoppable(token, this.isAlive(call.key, id))) {
				id = await this.newTab(work, !!call.inFront);
				await this.follow(call.key, work, id);
			}
			return this.act(call, work, id, STEPS.open, url.href);
		}

		if (name === WEB_MEDIA_TOOL) {
			return this.playOrPause(call, work);
		}
		if (name === WEB_GO_TOOL && (args.where === 'page' || args.where === 'close_page')) {
			const other = this.openIds().find(i => this.numbers.get(i) === args.page && (call.asker === 'central' || work.tabs.includes(i)));
			if (!other) {
				return failed(`There is no open page ${String(args.page ?? '')}. ${call.asker === 'central' ? await this.openPages(call.key) : ''}`.trim());
			}
			if (args.where === 'page') {
				if (call.inFront) {
					await this.place.show(other);
				}
				return this.workIn(call, work, other);
			}
			const closed = webPageName(this.about(other));
			await this.closeBox(work, other);
			await this.place.close(other);
			for (let i = 0; i < 20 && this.place.has(other); i++) {
				await timeout(100);
			}
			if (this.place.has(other)) {
				return failed(`The page is still open: ${closed}.`);
			}
			const now = this.pageOf(work);
			return { text: `Closed: ${closed}. ${now ? `You work on ${webPageName(this.about(now))} now.` : 'No page is open for you now.'}` };
		}

		const id = this.pageOf(work);
		if (!id) {
			return failed(this.place.noPage() ?? `No web page is open for you. Open one with ${WEB_OPEN_TOOL}.`);
		}
		const notAllowed = await mayUse(this.about(id).url);
		if (notAllowed) {
			return notAllowed;
		}
		await this.follow(call.key, work, id);
		if (work.touched) {
			const r = await this.tookOver(call, work, id, base, refused);
			if (r) {
				return r;
			}
		}

		if (work.told !== undefined && work.told !== id && name !== WEB_READ_TOOL && name !== WEB_GO_TOOL && name !== WEB_DIALOG_TOOL) {
			// CI-342: the refs the AI has are of another page (a window opened, or the one it worked on was closed)
			const isNew = work.tabs.includes(work.told), byUser = work.ofUser.has(id);
			const r = await this.answer(call, work, id, await this.playwright.getSummary(sessionOf(call.key), id));
			return { ...r, text: `Your step was not done yet: ${isNew ? `${byUser ? 'the user went to another page' : 'the page opened a new window'}, and you work in it now (back to the one before: ${WEB_GO_TOOL} with tab_before)` : 'the window you worked in was closed, and you are back on the page before'}. Do the step with the refs of this page:\n${r.text}` };
		}

		if (name === WEB_READ_TOOL) {
			return this.answer(call, work, id, await this.playwright.getSummary(sessionOf(call.key), id));
		}
		if (name === WEB_GO_TOOL) {
			const where = text('where');
			if (where === 'tab_before') {
				if (work.tabs.length < 2) {
					return failed('There is no tab before this one.');
				}
				await this.closeBox(work, id);
				work.tabs.pop();
				const before = this.pageOf(work);
				if (!before) {
					return failed(`The tab before this one was closed. Open a page with ${WEB_OPEN_TOOL}.`);
				}
				await this.follow(call.key, work, before);
				return this.answer(call, work, before, await this.playwright.getSummary(sessionOf(call.key), before));
			}
			work.kinds = new Set(); // (an order allowed before is not allowed again: loading its page again sends it again)
			return ['back', 'forward', 'reload'].includes(where) ? this.act(call, work, id, STEPS.go, where) : failed('"where" must be back, forward, reload, tab_before, page or close_page.');
		}
		if (name === WEB_DIALOG_TOOL) {
			if (work.dialog === undefined) {
				return failed(`The page shows no message box. Look at the page with ${WEB_READ_TOOL}.`);
			}
			const accept = args.accept === true;
			const risk = accept ? dialogRiskOf(work.dialog) : undefined;
			if (risk && risk !== work.lastRisk && !await byRule(this.about(id).url, risk, `Answer OK to "${work.dialog.slice(0, 120)}"`)) {
				const no = await refused(webRiskRequest(base(), risk, this.about(id), `Answer OK to "${work.dialog.slice(0, 200)}"`, work.dialog));
				if (no) {
					return no;
				}
			}
			work.lastRisk = undefined;
			if (risk) {
				work.kinds.add(risk);
			}
			const said = boxText(this.about(id), work.dialog!, accept ? 'ok' : 'cancel');
			work.dialog = undefined;
			const { result, notSent } = await this.holding(call, work, id, () => this.playwright.replyToDialog(sessionOf(call.key), id, accept, text('text') || undefined));
			const after = await this.answer(call, work, id, result.summary);
			return withNotSent({ ...after, text: `${said}\n${after.text}` }, notSent);
		}

		// a step on an element of the page
		const ref = text('ref').trim();
		if (ref ? !/^[a-z0-9]+$/i.test(ref) : name !== WEB_KEY_TOOL) {
			return failed('"ref" must be the ref of an element as the page text gives it, for example e12.');
		}
		const key = name === WEB_KEY_TOOL ? text('key') : name === WEB_TYPE_TOOL && args.enter === true ? 'Enter' : name === WEB_TYPE_TOOL || name === WEB_SELECT_TOOL ? 'none' : '';
		if (name === WEB_KEY_TOOL && !WEB_KEYS.includes(key)) {
			return failed(`"key" must be one of: ${WEB_KEYS.join(', ')}.`);
		}
		const at = ref ? `aria-ref=${ref}` : '';
		if (work.dialog !== undefined) {
			return failed(`The page shows a message box: "${work.dialog}". Answer it first with ${WEB_DIALOG_TOOL}.`);
		}
		let facts: WebElement;
		try {
			facts = await this.stoppable(token, this.playwright.invokeFunctionAtOnce<WebElement>(sessionOf(call.key), id, READ_ELEMENT, at, key));
		} catch (err) {
			if (token.isCancellationRequested) {
				throw err;
			}
			return failed(`There is no element "${ref}" on the page now. Read it again with ${WEB_READ_TOOL} and use the refs it gives.\nOriginal error: ${hideSecrets(err instanceof Error ? err.message : String(err), [...work.secrets])}`);
		}
		const isSecret = !!facts.secret && (name === WEB_TYPE_TOOL || name === WEB_SELECT_TOOL);
		let typed = name === WEB_SELECT_TOOL ? text('option') : text('text');
		const own = (await this.rules.rulesFor(this.about(id).url)).filter(r => r.secrets), saved = savedNameOf(typed);
		if (saved !== undefined && (own.length || isSecret)) {
			const value = own.flatMap(r => r.values).find(v => v.name.toLowerCase() === saved.toLowerCase())?.value;
			if (value === undefined) {
				return failed(own.length ? `Nothing is saved with the name "${saved}" for this site. Saved: ${own.flatMap(r => r.values.map(v => `"${v.name}"`)).join(', ') || 'nothing'}. With an empty text the user is asked.` : 'The user has no rule that lets you fill in this field. Type an empty text: then the user is asked to fill it in.');
			}
			typed = value;
			work.secrets.add(value);
		}
		const isOwn = isSecret && own.length > 0 && !!typed;
		if (isOwn) {
			work.secrets.add(typed);
			this.rules.used(own[0].site, `Fill in "${facts.field ?? 'a field'}"${saved !== undefined ? ` with the saved "${saved}"` : ''}`);
		} else if (isSecret) {
			await this.playwright.invokeFunctionAtOnce(sessionOf(call.key), id, SHOW_ARROW, at).catch(() => undefined);
			work.mute = true;
			try {
				const no = await refused(webSecretRequest(base(), this.about(id), facts.field ?? 'this field'));
				if (no) {
					return { ...no, secret: true };
				}
			} finally {
				work.mute = false;
				work.touched = false;
			}
			const r = await this.answer(call, work, id, await this.playwright.getSummary(sessionOf(call.key), id));
			return { ...r, text: `The user filled in this field on the page. You cannot see what is in it. The page now:\n${r.text}`, secret: true };
		}
		const risk = webRiskOf(facts, name === WEB_CLICK_TOOL ? { does: text('does'), element: text('element') } : {});
		const called = facts.names[0] ?? (text('element') || 'this element');
		if (risk && !await byRule(this.about(id).url, risk, `${name === WEB_CLICK_TOOL ? 'Click' : 'Press Enter for'} "${called.slice(0, 80)}"`)) {
			const what = name === WEB_CLICK_TOOL ? `Click "${called.slice(0, 80)}"` : `Press ${key === 'Space' ? 'Space' : 'Enter'}${facts.names.length ? `, which is the same as "${called.slice(0, 80)}",` : ''}`;
			const no = await refused(webRiskRequest(base(), risk, this.about(id), what, called));
			if (no) {
				return no;
			}
			work.touched &&= !isShared;
			if (work.touched) {
				const r = await this.tookOver(call, work, id, base, refused);
				if (r) {
					return r;
				}
			}
			// (the page can have changed while the question was open)
			const after = await this.playwright.invokeFunctionAtOnce<WebElement>(sessionOf(call.key), id, READ_ELEMENT, at, key).catch(() => undefined);
			if (!after || !isSameElement(facts, after)) {
				return failed(`Not done: the page changed while the question was open. Read it again with ${WEB_READ_TOOL}.`);
			}
		}
		work.lastRisk = risk;
		// (CI-348: nor does the page ask when it then really sends the code)
		work.kinds = new Set(risk ? [risk] : sendsOwnCode(facts) || signsIn(facts) ? ['send'] : []);
		if (at) {
			await this.playwright.invokeFunctionAtOnce(sessionOf(call.key), id, SHOW_ARROW, at).catch(() => undefined);
		}
		work.isSame = async () => isSameElement(facts, await this.playwright.invokeFunctionAtOnce<WebElement>(sessionOf(call.key), id, READ_ELEMENT, at, key));
		switch (name) {
			case WEB_CLICK_TOOL: return this.act(call, work, id, STEPS.click, at, args.double === true);
			case WEB_TYPE_TOOL:
			case WEB_SELECT_TOOL: {
				const r = await (name === WEB_TYPE_TOOL ? this.act(call, work, id, STEPS.type, at, typed, args.enter === true) : this.act(call, work, id, STEPS.select, at, typed));
				return isOwn ? { ...r, secret: true } : r;
			}
			case WEB_KEY_TOOL: return this.act(call, work, id, STEPS.key, at, key);
			default: return failed(`There is no web tool "${name}".`);
		}
	}

	/** Without an address: the tab on the screen in Agent Central (CI-350), else the user picks one of the open tabs; the AI hears nothing of the others. */
	private async useOpenPage(call: IWebCall, work: IWork, base: () => Parameters<typeof webUseRequest>[0], refused: (r: IPermissionRequest, onAnswer?: (a: IPermissionAnswer) => Promise<void> | void) => Promise<IWebRun | undefined>): Promise<IWebRun> {
		const tabs: (IWebTab & { visible: boolean })[] = [];
		for (const id of this.place.ids()) {
			const { title, url } = this.about(id);
			if (/^https?:/.test(url)) {
				tabs.push({ id, title, url, visible: this.place.isVisible(id) });
			}
		}
		if (!tabs.length) {
			return failed(this.place.noPage() ?? 'The user has no web page open in AnyAgent. Give the address as "url", or ask the user which page to use.');
		}
		tabs.sort((a, b) => Number(b.visible) - Number(a.visible));
		let id = tabs[0].id;
		const no = call.asker === 'central' ? undefined : await refused(webUseRequest(base(), { tabs: tabs.slice(0, 8) }), a => { id = tabs.find(t => t.id === a.choice)?.id ?? id; });
		if (no) {
			return no;
		}
		if (!this.place.has(id)) {
			return failed('This tab was closed while the question was open.');
		}
		work.allowed = true;
		return this.workIn(call, work, id);
	}

	/** An open tab becomes the one the AI works on. */
	private async workIn(call: IWebCall, work: IWork, id: string): Promise<IWebRun> {
		const own = work.tabs.indexOf(id);
		if (own >= 0) {
			work.tabs.splice(own, 1);
		} else {
			work.ofUser.add(id);
		}
		work.tabs.push(id);
		work.touched = false;
		await this.follow(call.key, work, id);
		return this.answer(call, work, id, await this.stoppable(call.token, this.playwright.getSummary(sessionOf(call.key), id)));
	}

	/** The user did something on the page: a card asks whether to go on. Gives what the call answers instead of its step. */
	private async tookOver(call: IWebCall, work: IWork, id: string, base: () => Parameters<typeof webTookOverRequest>[0], refused: (r: IPermissionRequest) => Promise<IWebRun | undefined>): Promise<IWebRun | undefined> {
		work.mute = true;
		try {
			const no = await refused(webTookOverRequest(base(), this.about(id)));
			if (no) {
				const closed = await this.closeBox(work, id);
				return closed ? { ...no, text: `${no.text}\n${closed}` } : no;
			}
		} finally {
			work.mute = false;
		}
		work.touched = false;
		work.dialog = undefined;
		await this.follow(call.key, work, id);
		const r = await this.answer(call, work, id, await this.playwright.getSummary(sessionOf(call.key), id));
		return { ...r, text: `Your step was not done: the user worked on the page first, and you can go on. This is the page as it is now:\n${r.text}` };
	}

	private async newTab(work: IWork, inFront: boolean): Promise<string> {
		const id = await this.place.create(inFront);
		work.tabs.push(id);
		return id;
	}

	/** The AI can work on this tab, and AnyAgent sees when the user does something on it. */
	private async follow(key: string, work: IWork, id: string): Promise<void> {
		if (!work.listeners.has(id)) {
			const page = await this.place.resolve(id);
			const store = new DisposableStore();
			work.listeners.set(id, store);
			if (page) {
				await page.whenLoaded();
				store.add(page.onDidUserInput(() => {
					if (work.waiting) {
						permissionRequests.holdCountdown(work.waiting);
					}
					if (work.active && !work.mute && work.tabs.at(-1) === id) {
						work.touched = true;
					}
					if (work.holds === id) {
						void this.playwright.invokeFunctionAtOnce(sessionOf(key), id, FREE_REQUESTS).catch(() => undefined);
					}
				}));
			}
		}
		if (!await this.playwright.isPageTracked(id)) {
			await this.playwright.startTrackingPage(id);
		}
		// (it is known there a moment later)
		for (let i = 0; i < 100; i++) {
			const error = await this.playwright.invokeFunctionAtOnce(sessionOf(key), id, 'async () => true').then(() => '', err => err instanceof Error ? err.message : String(err));
			if (!/^Page ".*" not found$/.test(error)) {
				return;
			}
			await timeout(100);
		}
	}

	/** False: the page of this tab hangs (a program error in it), nothing can be opened there any more. */
	private async isAlive(key: string, id: string): Promise<boolean> {
		return await raceTimeout(this.playwright.invokeFunctionAtOnce<boolean>(sessionOf(key), id, IS_ALIVE).catch(isBoxError), 5000) === true;
	}

	private stoppable<T>(token: CancellationToken, work: Promise<T>): Promise<T> {
		if (token.isCancellationRequested) {
			work.catch(() => undefined);
			return Promise.reject(new Error(STOPPED));
		}
		return new Promise<T>((resolve, reject) => {
			const sub = token.onCancellationRequested(() => reject(new Error(STOPPED)));
			work.then(resolve, reject).finally(() => sub.dispose());
		});
	}

	private async act(call: IWebCall, work: IWork, id: string, script: string, ...args: unknown[]): Promise<IWebRun> {
		if (call.token.isCancellationRequested) {
			return failed(STOPPED);
		}
		await this.noteSecrets(call.key, work, id);
		work.boxes.add(id);
		await this.place.holdBoxes(id, true).catch(() => undefined);
		const run = () => this.playwright.invokeFunction(sessionOf(call.key), id, script, args);
		const { result: r, notSent } = script === STEPS.open ? { result: await this.stoppable(call.token, run()), notSent: undefined } : await this.holding(call, work, id, run);
		const now = this.pageOf(work);
		if (now && now !== id) {
			await this.follow(call.key, work, now);
			const next = await this.answer(call, work, now, await this.stoppable(call.token, this.playwright.getSummary(sessionOf(call.key), now)));
			return withNotSent({ ...next, text: `A new tab opened and you work on it now (back to the one before: ${WEB_GO_TOOL} with tab_before):\n${next.text}` }, notSent);
		}
		if (!now) {
			return withNotSent({ text: 'Done. The page closed its tab.' }, notSent);
		}
		// (a message box ends the step, but the step is done)
		const done = !r.error || dialogOf(r.summary) !== undefined;
		const page = await this.answer(call, work, id, r.summary);
		return withNotSent(done ? page : { text: `${hideSecrets(shortError(r.error!), [...work.secrets])}\n\n${page.text}`, isError: true }, notSent);
	}

	/**
	 * Does a step while the page's requests that order, pay, send, publish or delete wait. However it ends (Stop, a closed
	 * tab, no answer, an error), nothing keeps waiting: what was not allowed is not sent.
	 */
	private async holding<T extends { summary: string; error?: string }>(call: IWebCall, work: IWork, id: string, step: () => Promise<T>): Promise<{ result: T; notSent?: IWebRun }> {
		const session = sessionOf(call.key), site = this.about(id).url;
		// (CI-351: what the page sends because of the step falls under the same rule)
		const may = (await this.rules.rulesFor(site)).flatMap(r => r.may);
		may.forEach(k => work.kinds.add(k));
		if (work.holds !== id) {
			await this.endHold(call.key, work);
			// (a message box that came by itself is answered without it)
			const isHeld = await this.stoppable(call.token, this.playwright.invokeFunctionAtOnce(session, id, HOLD_REQUESTS, [...work.kinds]).then(() => true, err => { if (isBoxError(err)) { return false; } throw err; }));
			work.holds = isHeld ? id : undefined;
		}
		work.inStep = true;
		work.isCancelled = false;
		let notSent: IWebRun | undefined, asked = false;
		try {
			let done = step(), over = done.then(() => true, () => true);
			for (let isOver = false; ;) {
				isOver ||= await this.stoppable(call.token, Promise.race([over, timeout(150).then(() => false)]));
				// (it cannot be read while a message box is open or when the tab was closed)
				const now = await this.stoppable(call.token, this.playwright.invokeFunctionAtOnce<{ waiting: IWaitingRequest[]; dropped: IWaitingRequest[]; went: boolean }>(session, id, WAITING_REQUESTS, [...work.kinds]).catch(() => undefined));
				if (now?.dropped.length) {
					notSent ??= { text: notSentText(now.dropped[0], 'A message box was open, so the user could not be asked.'), isError: true };
				}
				const first = now?.waiting[0];
				const what = first && `${first.risk} ${first.method} ${first.host}${first.path}`;
				if (first && what === work.owed) {
					work.owed = undefined;
					work.kinds.add(first.risk);
				} else if (first) {
					asked = true;
					if (!this.place.keepsHeld) {
						// it is stopped before the question, and the step is done again after the OK: so it is never sent without one
						await this.playwright.invokeFunctionAtOnce(session, id, DROP_REQUESTS).catch(() => undefined);
					}
					const request = webSendRequest({ id: generateUuid(), key: call.key, asker: call.asker, who: call.who, tool: call.name, args: call.args }, { ...first, path: hideSecrets(first.path, [...work.secrets]) }, this.about(id));
					work.waiting = request.id;
					const alive = disposableWindowInterval(mainWindow, () => { void this.playwright.invokeFunctionAtOnce(session, id, KEEP_HOLDING).catch(() => undefined); }, 1500);
					const a = await call.ask?.(request).finally(() => { work.waiting = undefined; alive.dispose(); });
					if (a && isAllowAnswer(a) && !call.token.isCancellationRequested) {
						work.kinds.add(first.risk);
						if (!this.place.keepsHeld) {
							await this.stoppable(call.token, over);
							await this.playwright.invokeFunctionAtOnce(session, id, DROP_NO_MORE, [...work.kinds]).catch(() => undefined);
							if (!await work.isSame?.().catch(() => false)) {
								work.owed = what;
								break;
							}
							done = step();
							// (only when it is sure: with a message box open the page cannot be asked, and it can have been sent)
							over = done.then(async r => {
								if (r.error && await this.playwright.invokeFunctionAtOnce<boolean>(session, id, NOTHING_SENT).catch(() => false)) {
									work.owed = what;
								}
								return true;
							}, () => true);
							isOver = false;
							continue;
						}
					} else {
						const no = a ? refusedRun(request, isAllowAnswer(a) ? { answer: 'cancelled' } : a) : undefined;
						notSent = { text: notSentText(first, a?.answer === 'timeout' ? 'The user did not answer.' : 'The user did not allow it.'), isError: true, notRun: no?.notRun ?? { by: 'setting' } };
						await this.playwright.invokeFunctionAtOnce(session, id, DROP_REQUESTS).catch(() => undefined);
					}
				} else if (isOver && !now?.went) {
					break;
				}
			}
			const result = await this.stoppable(call.token, done);
			if (work.owed && !notSent) {
				notSent = { text: 'The user allows what the page wanted to send, but it was stopped before the question and was NOT sent yet. Do the same on the page again from its first click: then it is sent without a question.', isError: true };
			}
			if (asked && this.pageOf(work) === id) {
				// (the page as it is after the answer)
				await this.stoppable(call.token, this.playwright.invokeFunctionAtOnce(session, id, SETTLE).catch(() => undefined));
				// (what was allowed is done, also when the answer took longer than the step waits)
				return { result: { ...result, error: notSent ? result.error : undefined, summary: await this.stoppable(call.token, this.playwright.getSummary(session, id)) }, notSent };
			}
			return { result, notSent };
		} finally {
			work.inStep = false;
			await this.endHold(call.key, work);
		}
	}

	/**
	 * Nothing waits any more. With a message box open it stays until that is answered: what the page sends then waits again
	 * when the AI answered it, and goes out when the user did.
	 */
	private async endHold(key: string, work: IWork): Promise<void> {
		const id = work.holds;
		if (!id) {
			return;
		}
		const end = (send: boolean) => this.playwright.invokeFunctionAtOnce(sessionOf(key), id, END_HOLD, send).then(() => false, isBoxError);
		if (!await end(false)) {
			work.holds = undefined;
			return;
		}
		void (async () => {
			while (work.holds === id) {
				await timeout(work.active ? 300 : 1000);
				if (work.inStep) {
					return;
				}
				if (!await end(!work.isCancelled)) {
					work.holds = undefined;
				}
			}
			if (!work.active) {
				await this.leave(key, work);
			}
		})();
	}

	/** What is in the fields for passwords, codes and card numbers; undefined: it cannot be read now. */
	private async noteSecrets(key: string, work: IWork, id: string): Promise<readonly string[] | undefined> {
		// (a page that hangs never answers)
		const values = await raceTimeout(this.playwright.invokeFunctionAtOnce<string[] | undefined>(sessionOf(key), id, READ_SECRETS).catch(() => undefined), 10000);
		values?.forEach(v => work.secrets.add(v));
		return values;
	}

	/** The page text as the AI gets it. */
	private async answer(call: IWebCall, work: IWork, id: string, summary: string): Promise<IWebRun> {
		work.dialog = dialogOf(summary);
		work.told = id;
		const rules: readonly IWebRule[] = await this.rules.rulesFor(this.about(id).url);
		let text = summary;
		if (/^Active file chooser dialog$/m.test(summary)) {
			await this.playwright.replyToFileChooser(sessionOf(call.key), id, []).catch(() => undefined);
			text = summary.replace(/^Active file chooser dialog$/m, 'The page asked for a file. Only the user can choose files, so nothing was chosen.');
		}
		const values = work.dialog === undefined ? await this.noteSecrets(call.key, work, id) : [];
		text = hideSecrets(text, values && [...work.secrets]);
		work.seen = `${work.seen}\n${text}`.slice(-SEEN_MAX);
		const open = call.asker === 'central' ? await this.openPages(call.key) : '';
		const page = [rules.length ? webRuleLine(rules) : '', open, fitPage(text)].filter(t => t).join('\n');
		return { text: work.dialog === undefined ? page : `${boxText(this.about(id), work.dialog, 'open')}\n${page}` };
	}
}

const isBoxError = (err: unknown) => /dialog is open/.test(String(err));

function withNotSent(run: IWebRun, notSent: IWebRun | undefined): IWebRun {
	return notSent ? { ...run, ...notSent, text: `${notSent.text}\n\nThe page now:\n${run.text}` } : run;
}

const sessionOf = (key: string) => `anyagent-web:${key}`;

const isSameElement = (a: WebElement, b: WebElement) => a.url === b.url && a.goes === b.goes && a.names.join('\n') === b.names.join('\n');

/** The first lines of an error of a step: the rest repeats the page. */
function shortError(error: string): string {
	return error.length > 1500 ? `${error.slice(0, 1500)}...` : error;
}

/** The user did it: no error of the page, and nothing to try again. */
function stoppedInChrome(): IWebRun {
	return { ...failed(STOPPED_IN_CHROME), notRun: { by: 'user' } };
}

function failed(text: string): IWebRun {
	return { text: JSON.stringify({ success: false, error: text }, undefined, 2), isError: true };
}
