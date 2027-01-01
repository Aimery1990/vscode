/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { GitReportError, IGitReport } from '../common/gitRemote.js';
import { showGitReport } from './gitRemoteSection.js';

/** What the dialog asks before it does something. */
export interface IGitDialogQuestion {
	readonly text: string;
	/** Commit: the message, filled in. */
	readonly message?: string;
	readonly list?: { readonly title: string; readonly lines: readonly { readonly label: string; readonly kind?: string }[] };
	/** More to fill in, below the text; what is filled in is read by `run`. */
	form?(parent: HTMLElement): void;
	/** Something that goes on in the dialog until it is closed; it takes the place of a button. Disposed when the dialog closes. */
	view?(parent: HTMLElement): IDisposable;
	/** The button that does it. undefined: there is nothing to do, only Close. */
	readonly button?: string;
	/** A text: it is done. A question: there is something to ask first. */
	run?(message: string, token: CancellationToken): Promise<IGitDialogQuestion | string>;
	/** Buttons that lead to the next question (or do it: a text) instead of `button`. */
	readonly answers?: readonly { readonly button: string; readonly working: string; next(token: CancellationToken): Promise<IGitDialogQuestion | string> }[];
}

export interface IGitDialogOptions {
	readonly title: string;
	readonly icon: ThemeIcon;
	/** Reads what there is to ask (`working`: shown meanwhile). A text instead of a question: it is done already. */
	readonly working: string;
	prepare(token: CancellationToken): Promise<IGitDialogQuestion | string>;
	/** It worked: the dialog is closed. */
	done(text: string): void;
	copy(text: string): Promise<void>;
}

/** Lines that are drawn; the rest is only counted. */
const MAX_LINES = 500;

/** CI-324: the small dialog of Commit, Push and Pull. Cancel (and Escape) stops what is running. */
export function openGitDialog(parent: HTMLElement, options: IGitDialogOptions): void {
	const overlay = append(parent, $('.workspace-git-overlay'));
	const modal = append(overlay, $('.create-resource-modal.workspace-git-dialog', { role: 'dialog', 'aria-label': options.title, tabindex: '-1' }));
	const title = append(modal, $('.workspace-git-dialog-title'));
	append(title, $('span' + ThemeIcon.asCSSSelector(options.icon)));
	append(title, $('span', {}, options.title));
	const body = append(modal, $('.workspace-git-dialog-body'));
	const result = append(modal, $('.git-remote-result', { role: 'status' }));
	const buttons = append(modal, $('.workspace-git-dialog-buttons'));
	const cancel = append(buttons, $<HTMLButtonElement>('button.workspace-git-button', { type: 'button' }, 'Cancel'));
	let actions: HTMLButtonElement[] = [];
	const action = (text: string, primary: boolean, click: () => Promise<void>) => {
		const button = append(buttons, $<HTMLButtonElement>(`button.workspace-git-button${primary ? '.primary' : ''}`, { type: 'button' }, text));
		button.onclick = async () => {
			actions.forEach(b => b.disabled = true);
			await click();
			actions.forEach(b => b.disabled = false);
		};
		actions.push(button);
		return button;
	};

	let running: CancellationTokenSource | undefined;
	let view: IDisposable | undefined;
	const close = () => {
		view?.dispose();
		running?.dispose(true);
		overlay.remove();
	};
	cancel.onclick = close;
	overlay.onkeydown = e => {
		if (e.key === 'Escape') {
			e.stopPropagation();
			close();
		}
	};
	const show = (report: IGitReport | string) => {
		result.style.display = '';
		showGitReport(result, report, options.copy);
	};
	/** Runs one step; a failure is shown and the dialog stays. */
	const work = async <T>(text: string, step: (token: CancellationToken) => Promise<T>): Promise<T | undefined> => {
		const own = running = new CancellationTokenSource();
		show(text);
		try {
			return await step(own.token);
		} catch (err) {
			if (!isCancellationError(err)) {
				show(err instanceof GitReportError ? err.report : { kind: 'failed', text: 'This did not work. The original message is below.', raw: String((err as Error | undefined)?.message ?? err) });
			}
			return undefined;
		}
	};
	const finish = (text: string) => {
		if (overlay.isConnected) {
			overlay.remove();
		}
		options.done(text);
	};

	const goOn = (question: IGitDialogQuestion | string | undefined) => {
		if (typeof question === 'string') {
			finish(question);
		} else if (question && overlay.isConnected) {
			ask(question);
		}
	};
	const ask = (question: IGitDialogQuestion) => {
		clearNode(body);
		actions.forEach(b => b.remove());
		actions = [];
		result.style.display = 'none';
		append(body, $('.workspace-git-dialog-text', {}, question.text));
		question.form?.(body);
		view = question.view?.(body);
		let message: HTMLTextAreaElement | undefined;
		if (question.message !== undefined) {
			append(body, $('label.workspace-git-choice-detail', {}, 'Message:'));
			message = append(body, $<HTMLTextAreaElement>('textarea.workspace-git-message', { 'aria-label': 'Message', rows: '3' }));
			message.value = question.message;
		}
		if (question.list) {
			append(body, $('.workspace-git-choice-detail', {}, question.list.title));
			const list = append(body, $('.workspace-git-list'));
			for (const line of question.list.lines.slice(0, MAX_LINES)) {
				const row = append(list, $('.workspace-git-list-row'));
				if (line.kind) {
					append(row, $('span.workspace-git-list-kind', {}, line.kind));
				}
				append(row, $('span', {}, line.label));
			}
			if (question.list.lines.length > MAX_LINES) {
				append(list, $('.workspace-git-list-row', {}, `and ${question.list.lines.length - MAX_LINES} more`));
			}
		}
		const { button, run, answers } = question;
		if (answers) {
			for (const answer of answers) {
				action(answer.button, false, async () => goOn(await work(answer.working, token => answer.next(token))));
			}
			cancel.focus(); // (Enter alone must not decide this)
			return;
		}
		if (!button || !run) {
			cancel.textContent = 'Close';
			cancel.focus();
			return;
		}
		const go = action(button, true, async () => goOn(await work(`${button} is running...`, token => run(message?.value ?? '', token))));
		(message ?? go).focus();
		message?.select();
	};

	modal.focus();
	void work(options.working, token => options.prepare(token)).then(question => {
		if (question === undefined) {
			cancel.textContent = 'Close';
		}
		goOn(question);
	});
}
