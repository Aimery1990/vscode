/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { IGitReport, withoutGitSecrets } from '../common/gitRemote.js';
import './media/gitRemoteSection.css';

const BUTTON_TEXT = 'Test & Verify Git';

export interface IGitRemoteSectionOptions {
	/** Always open and without a title (default: folded, opened by a click on the title). */
	readonly fixed?: boolean;
	readonly remoteLabel: string;
	/** undefined: there is no choice of the branch. */
	readonly branchPlaceholder?: string;
	/** Asks the server (or, without an address, looks at the local folder). */
	check(url: string, branch: string, token: CancellationToken): Promise<IGitReport>;
	/** What Create will do with the target folder; shown before Create is pressed. `attention`: not what one may expect. */
	describeTarget(url: string, branch: string): Promise<{ readonly text: string; readonly attention: boolean }>;
	/** Puts more inputs below the branch. */
	moreInputs?(parent: HTMLElement): void;
	copy(text: string): Promise<void>;
}

/** Draws `report` into a `.git-remote-result` box; a text: nothing is known yet. */
export function showGitReport(box: HTMLElement, report: IGitReport | string, copyText: (text: string) => Promise<void>): void {
	clearNode(box);
	if (typeof report === 'string') {
		box.className = 'git-remote-result';
		append(box, $('.git-remote-result-text', {}, report));
		return;
	}
	box.className = `git-remote-result ${report.kind}`;
	const line = append(box, $('.git-remote-result-line'));
	append(line, $('span' + ThemeIcon.asCSSSelector(report.kind === 'ok' ? Codicon.pass : report.kind === 'failed' ? Codicon.error : Codicon.info)));
	append(line, $('.git-remote-result-text', {}, report.text));
	if (report.raw) {
		const copy = append(line, copyIconButton('git-remote-copy', 'Copy the result and the original message'));
		copy.onclick = () => copyText(`${report.text}\n\n${report.raw}`).then(() => showCopied(copy), () => showCopied(copy, false));
		append(box, $('pre.git-remote-raw', {}, report.raw));
	}
}

/**
 * UI-267: the "Git Repository & Branch Binding" part of the create dialogs (one implementation for all of them). The
 * result has a place of a fixed height, so nothing below it moves; it is gone as soon as the address or the branch changes.
 */
export class GitRemoteSection {
	readonly element: HTMLElement;
	private readonly header: HTMLElement;
	private readonly chevron: HTMLElement;
	private readonly hint: HTMLElement;
	private readonly content: HTMLElement;
	private readonly remoteInput: HTMLInputElement;
	private readonly branchInput: HTMLInputElement | undefined;
	private readonly testButton: HTMLButtonElement;
	private readonly testLabel: HTMLElement;
	private readonly result: HTMLElement;
	private readonly target: HTMLElement;
	private expanded = false;
	private running: CancellationTokenSource | undefined;
	private targetRequest = 0;

	constructor(parent: HTMLElement, private readonly options: IGitRemoteSectionOptions) {
		this.element = append(parent, $('.form-group.git-remote-section'));
		this.header = append(this.element, $('.git-remote-header'));
		const title = append(this.header, $('.git-remote-title'));
		this.chevron = append(title, $('span' + ThemeIcon.asCSSSelector(Codicon.chevronRight)));
		append(title, $('span' + ThemeIcon.asCSSSelector(Codicon.sourceControl)));
		append(title, $('span', {}, 'Git Repository & Branch Binding (Optional)'));
		this.hint = append(this.header, $('span.git-remote-hint'));
		this.header.onclick = () => this.setExpanded(!this.expanded);

		this.content = append(this.element, $('.git-remote-content'));
		const input = (label: string, placeholder: string) => {
			const row = append(this.content, $('div'));
			append(row, $('label', {}, label));
			const el = append(row, $<HTMLInputElement>('input.monaco-inputbox', { 'aria-label': label }));
			el.placeholder = placeholder;
			el.oninput = () => this.changed();
			return el;
		};
		this.remoteInput = input(options.remoteLabel, 'e.g. git@github.com:org/repo.git or https://github.com/org/repo.git');
		this.branchInput = options.branchPlaceholder === undefined ? undefined : input('Target Branch:', options.branchPlaceholder);
		options.moreInputs?.(this.content);
		this.target = append(this.content, $('.git-remote-target'));

		this.testButton = append(append(this.content, $('div')), $<HTMLButtonElement>('button.git-remote-test', { type: 'button' }));
		append(this.testButton, $('span' + ThemeIcon.asCSSSelector(Codicon.plug)));
		this.testLabel = append(this.testButton, $('span', {}, BUTTON_TEXT));
		this.testButton.onclick = () => this.test();
		this.result = append(this.content, $('.git-remote-result', { role: 'status' }));
		this.element.classList.toggle('fixed', !!options.fixed);
		this.setExpanded(!!options.fixed);
		this.clearResult();
	}

	get url(): string { return this.remoteInput.value.trim(); }
	get branch(): string { return this.branchInput?.value.trim() ?? ''; }

	/** Fills in what is given and still empty (the defaults of a template). */
	setDefaults(url: string | undefined, branch: string | undefined): void {
		if ((url && !this.url) || (branch && !this.branch)) {
			this.fill(this.remoteInput.value || (url ?? ''), this.branchInput?.value || (branch ?? ''));
		}
	}

	clear(): void {
		if (this.remoteInput.value || this.branchInput?.value) {
			this.fill('', '');
		}
	}

	private fill(url: string, branch: string): void {
		this.remoteInput.value = url;
		if (this.branchInput) {
			this.branchInput.value = branch;
		}
		this.changed();
	}

	/** Shows why the repository could not be set up; everything that was typed stays. */
	showReport(report: IGitReport): void {
		this.stop();
		this.setExpanded(true);
		this.show(report);
		this.result.scrollIntoView({ block: 'nearest' });
	}

	/** Stops a test that is still running. */
	stop(): void {
		this.running?.dispose(true);
		this.running = undefined;
		this.testButton.disabled = false;
		this.testLabel.textContent = BUTTON_TEXT;
	}

	/** The folder of the new item is another one now. */
	async updateTarget(): Promise<void> {
		const request = ++this.targetRequest;
		const url = this.url;
		const target = url || this.options.fixed ? await this.options.describeTarget(url, this.branch).catch(() => undefined) : undefined;
		if (request === this.targetRequest) {
			this.target.textContent = target?.text ?? '';
			this.target.classList.toggle('attention', !!target?.attention);
		}
	}

	private changed(): void {
		this.stop();
		this.clearResult();
		void this.updateTarget();
	}

	private setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.element.classList.toggle('expanded', expanded);
		this.chevron.className = ThemeIcon.asClassName(expanded ? Codicon.chevronDown : Codicon.chevronRight);
		this.hint.textContent = expanded ? 'Collapse' : 'Configure Git...';
	}

	private async test(): Promise<void> {
		this.stop();
		const running = this.running = new CancellationTokenSource();
		this.testButton.disabled = true;
		this.testLabel.textContent = 'Testing...';
		this.clearResult('Asking the server. This takes up to 20 seconds.');
		void this.updateTarget();
		let report: IGitReport | undefined;
		try {
			report = await this.options.check(this.url, this.branch, running.token);
		} catch (err) {
			report = isCancellationError(err) ? undefined : { kind: 'failed', text: 'The test could not be run. The original message is below.', raw: withoutGitSecrets(String((err as Error | undefined)?.message ?? err), this.url) };
		}
		// (stopped: the address was changed, or another test was started)
		if (this.running === running) {
			this.stop();
			if (report) {
				this.show(report);
			}
		}
	}

	private clearResult(text = 'Not tested yet. The result will be shown here.'): void {
		showGitReport(this.result, text, this.options.copy);
	}

	private show(report: IGitReport): void {
		showGitReport(this.result, report, this.options.copy);
	}
}
