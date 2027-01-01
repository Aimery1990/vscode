/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { WebContents } from 'electron';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../log/common/log.js';

/** Electron's own event for alert() and confirm() of a page: its listener shows the Mac message box. Not a public one. */
const RUN_BOX = '-run-dialog';
const CANCEL_BOXES = '-cancel-dialogs';

interface IBoxInfo {
	readonly dialogType: string;
	readonly messageText: string;
}

/** What is used of a WebContents. */
type IBoxSource = Pick<NodeJS.EventEmitter, 'on' | 'removeListener' | 'removeAllListeners' | 'listeners'>;

/**
 * CI-322: the message boxes (alert, confirm) of a page. While an AI works in the tab they are not shown: a Mac message box
 * hangs on the AnyAgent window and takes every click for it, also those on Stop and on the buttons of a question. The AI
 * answers them; what it leaves open is answered with Cancel. As soon as the user does something in the tab, and always when no
 * AI works there, the box is shown as before. Without the event (a later Electron) nothing is changed.
 */
export class BrowserViewPageBoxes extends Disposable {
	private _isHeld = false;
	private _open: { readonly message: string; readonly answer: (ok: boolean, text: string) => void } | undefined;

	constructor(webContents: WebContents | IBoxSource, log: ILogService) {
		super();
		const source = webContents as IBoxSource;
		const shown = source.listeners(RUN_BOX);
		if (!shown.length) {
			log.warn('[BrowserView] Message boxes of pages cannot be held: this Electron has no "-run-dialog".');
			return;
		}
		const run = (info: IBoxInfo | undefined, answer: (ok: boolean, text: string) => void) => {
			if (this._isHeld && typeof answer === 'function' && typeof info?.messageText === 'string' && (info.dialogType === 'alert' || info.dialogType === 'confirm')) {
				this._open = { message: info.messageText, answer };
				return;
			}
			shown.forEach(l => l.call(source, info, answer));
		};
		// (answered by the AI, or the page is gone)
		const over = () => { this._open = undefined; };
		source.removeAllListeners(RUN_BOX);
		source.on(RUN_BOX, run);
		for (const e of [CANCEL_BOXES, 'render-process-gone', 'destroyed']) {
			source.on(e, over);
		}
		this._register(toDisposable(() => {
			this.hold(false);
			source.removeListener(RUN_BOX, run);
			shown.forEach(l => source.on(RUN_BOX, l as (...args: unknown[]) => void));
			for (const e of [CANCEL_BOXES, 'render-process-gone', 'destroyed']) {
				source.removeListener(e, over);
			}
		}));
	}

	get isHeld(): boolean {
		return this._isHeld;
	}

	/** An AI works in the tab from now on, or no longer. Gives the text of a box that was open and got Cancel. */
	hold(on: boolean): string | undefined {
		this._isHeld = on;
		const open = this._open;
		if (on || !open) {
			return undefined;
		}
		this._open = undefined;
		open.answer(false, '');
		return open.message;
	}

	/** The user works in the tab: the next box is the user's. One that is open stays the AI's. */
	userWorks(): void {
		this._isHeld = false;
	}
}
