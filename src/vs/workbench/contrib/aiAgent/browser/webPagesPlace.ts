/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { BrowserMediaAction, IBrowserMediaState } from '../../../../platform/browserView/common/browserView.js';
import { BrowserViewUri } from '../../../../platform/browserView/common/browserViewUri.js';
import { IPlaywrightService } from '../../../../platform/browserView/common/playwrightService.js';
import { WebPageSteps } from '../../../../platform/chromeLink/common/chromeLink.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IBrowserViewWorkbenchService } from '../../browserView/common/browserView.js';

/** A page that can be worked on. */
export interface IWebPlacePage {
	/** It is loaded far enough to be read and clicked. */
	whenLoaded(): Promise<void>;
	/** The user (not the AI) clicked or pressed a key on it. */
	readonly onDidUserInput: Event<void>;
}

/**
 * CI-355: where the web pages are that an AI works on. What the AI may do, what asks and what is hidden is the same
 * everywhere and stays in webPagesService.ts; only what differs from browser to browser is here.
 */
export interface IWebPagesPlace {
	readonly steps: WebPageSteps;
	/** The pages are in the user's own Chrome. */
	readonly inChrome: boolean;
	/** What waits for the user is not sent when the connection to the page breaks. False: the browser sends it then. */
	readonly keepsHeld: boolean;
	/** Why nothing can be done on web pages now, for the AI and the user. */
	problem(): Promise<string | undefined>;
	/** What the AI hears when it has no page and the user has none for it; undefined: the usual words. */
	noPage(): string | undefined;
	/** The user stopped the AI in the browser itself. */
	onStopped(handler: () => void): IDisposable;
	/** All pages that are open. */
	ids(): readonly string[];
	has(id: string): boolean;
	about(id: string): { readonly title: string; readonly url: string };
	isVisible(id: string): boolean;
	/** The page the user looks at now. */
	front(): string | undefined;
	resolve(id: string): Promise<IWebPlacePage | undefined>;
	/** A new empty page. */
	create(inFront: boolean): Promise<string>;
	show(id: string): Promise<void>;
	close(id: string): Promise<void>;
	media(id: string, action: BrowserMediaAction): Promise<IBrowserMediaState | undefined>;
	/** The message boxes of the page wait for the AI, or no longer; gives the text of one that got Cancel. */
	holdBoxes(id: string, on: boolean): Promise<string | undefined>;
	/** The page `parent` opened the page `id`. False: it must not come to the front. */
	onOpened(handler: (id: string, parent: string) => boolean): IDisposable;
}

/** The web pages in AnyAgent's own tabs. */
export class BuiltInWebPages implements IWebPagesPlace {
	readonly inChrome = false;
	readonly keepsHeld = true;

	constructor(
		@IPlaywrightService public readonly steps: IPlaywrightService,
		@IEditorService private readonly editorService: IEditorService,
		@IBrowserViewWorkbenchService private readonly views: IBrowserViewWorkbenchService,
	) { }

	async problem(): Promise<string | undefined> {
		return undefined;
	}

	noPage(): string | undefined {
		return undefined;
	}

	onStopped(): IDisposable {
		return Disposable.None;
	}

	private model(id: string) {
		return this.views.getKnownBrowserViews().get(id)?.model;
	}

	ids(): readonly string[] {
		return [...this.views.getKnownBrowserViews().keys()];
	}

	has(id: string): boolean {
		return this.views.getKnownBrowserViews().has(id);
	}

	about(id: string): { readonly title: string; readonly url: string } {
		const model = this.model(id);
		return { title: model?.title ?? '', url: model?.url ?? '' };
	}

	isVisible(id: string): boolean {
		return !!this.model(id)?.visible;
	}

	front(): string | undefined {
		const resource = this.editorService.activeEditor?.resource;
		return resource && BrowserViewUri.getId(resource);
	}

	async resolve(id: string): Promise<IWebPlacePage | undefined> {
		const model = await this.views.getKnownBrowserViews().get(id)?.resolve();
		return model && {
			onDidUserInput: model.onDidUserInput,
			whenLoaded: async () => {
				// (a tab that a click opened: it cannot be worked on before something is loaded in it)
				// (CI-346: a page with a video is never done with loading: 0.3 s are enough when it has a title, else 1.5 s)
				for (let i = 0; i < 100 && (!model.url || (model.loading && i < (model.title ? 3 : 15))); i++) {
					await timeout(100);
				}
				if (!model.visible) {
					// (a page that was never drawn has no size, and nothing on it can be clicked)
					await model.captureScreenshot().catch(() => undefined);
				}
			}
		};
	}

	async create(inFront: boolean): Promise<string> {
		const id = generateUuid();
		// (a tab that has loaded nothing yet cannot be worked on, so it begins with an empty page)
		await this.views.getOrCreateLazy(id, { url: 'about:blank' }).resolve();
		await this.editorService.openEditor({ resource: BrowserViewUri.forId(id), options: { pinned: true, inactive: !inFront, preserveFocus: true } });
		return id;
	}

	async show(id: string): Promise<void> {
		await this.editorService.openEditor({ resource: BrowserViewUri.forId(id), options: { pinned: true, preserveFocus: true } });
	}

	async close(id: string): Promise<void> {
		await this.editorService.closeEditors(this.editorService.findEditors(BrowserViewUri.forId(id)));
	}

	async media(id: string, action: BrowserMediaAction): Promise<IBrowserMediaState | undefined> {
		return this.model(id)?.pageMedia(action);
	}

	async holdBoxes(id: string, on: boolean): Promise<string | undefined> {
		return this.model(id)?.holdPageBoxes(on);
	}

	onOpened(handler: (id: string, parent: string) => boolean): IDisposable {
		return this.views.registerOpenHandler({
			shouldOpenEditor: (input, _owner, options) => {
				if (!options.parentViewId || handler(input.id, options.parentViewId)) {
					return true;
				}
				void this.editorService.openEditor({ resource: BrowserViewUri.forId(input.id), options: { pinned: true, inactive: true, preserveFocus: true } });
				return false;
			}
		});
	}
}
