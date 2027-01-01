/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { IRepositoryNode, RepositoryState, RepositoryTree } from '../common/repositoryTree.js';
import './media/repositoryTreeView.css';

const STATES: Readonly<Record<RepositoryState, readonly [ThemeIcon, string]>> = {
	waiting: [Codicon.clock, 'Waiting'],
	working: [Codicon.sync, 'Working'],
	done: [Codicon.pass, 'Done'],
	skipped: [Codicon.debugStepOver, 'Skipped'],
	failed: [Codicon.error, 'Failed'],
	notFetched: [Codicon.circleSlash, 'Not fetched'],
	stopped: [Codicon.debugStop, 'Stopped'],
};

interface IRow {
	readonly element: HTMLElement;
	readonly toggle: HTMLButtonElement;
	readonly icon: HTMLElement;
	readonly state: HTMLElement;
	readonly note: HTMLElement;
	readonly raw: HTMLElement;
	readonly logButton: HTMLButtonElement;
	readonly logPanel: HTMLElement;
	readonly log: HTMLElement;
	readonly again: HTMLButtonElement;
	readonly children: HTMLElement;
	drawn: readonly IRepositoryNode[];
}

/** Its reason is shown as a whole. */
const isProblem = (node: IRepositoryNode) => node.state === 'failed' || node.state === 'skipped';

/** Every repository below `node`. */
const inside = (node: IRepositoryNode): IRepositoryNode[] => node.children.flatMap(c => [c, ...inside(c)]);

/** CI-329: "Also get the Git repositories inside", not ticked. */
export const INNER_REPOSITORIES_TITLE = 'Also get the Git repositories inside';

/**
 * CI-329: the repositories of a {@link RepositoryTree}, each with its state and its log. The box and every row have a fixed
 * height, and a change is drawn only in the row it belongs to and in the ones above it.
 */
export class RepositoryTreeView extends Disposable {
	readonly element: HTMLElement;
	private readonly summary: HTMLElement;
	private readonly stopButton: HTMLButtonElement;
	private readonly list: HTMLElement;
	private readonly rows = new Map<IRepositoryNode, IRow>();
	private running: CancellationTokenSource | undefined;
	/** Ends when nothing runs any more. */
	ended: Promise<void> = Promise.resolve();

	constructor(parent: HTMLElement, private readonly tree: RepositoryTree, private readonly copy: (text: string) => Promise<void>) {
		super();
		this.element = append(parent, $('.repository-tree'));
		const top = append(this.element, $('.repository-tree-top'));
		this.summary = append(top, $('.repository-tree-summary', { role: 'status' }));
		this.stopButton = append(top, $<HTMLButtonElement>('button.workspace-git-button', { type: 'button', title: 'What was fetched already stays' }, 'Stop'));
		this.stopButton.onclick = () => this.stop();
		this.list = append(this.element, $('.repository-tree-list'));
		this.addRow(this.list, tree.root);
		this.open(tree.root, true);
		// One repository has changed (its state, its log, or which ones are in it): only its row and the rows above it are drawn again
		this._register(tree.onDidChange(node => this.update(node)));
	}

	get isRunning(): boolean {
		return !!this.running;
	}

	stop(): void {
		this.running?.cancel();
	}

	override dispose(): void {
		this.stop();
		super.dispose();
	}

	/** Gets `from` (default: all). At the end the rows that failed are open. */
	run(from?: IRepositoryNode): Promise<void> {
		return this.ended = (async () => {
			const running = this.running = new CancellationTokenSource();
			this.updateButtons();
			try {
				await this.tree.run(running.token, from);
			} finally {
				running.dispose();
				this.running = undefined;
			}
			if (!this._store.isDisposed) {
				this.updateButtons();
				this.updateSummary();
				this.showProblems();
			}
		})();
	}

	private addRow(parent: HTMLElement, node: IRepositoryNode): void {
		const element = append(parent, $('.repository-tree-node'));
		const line = append(element, $('.repository-tree-row', { title: node.folder.fsPath }));
		const toggle = append(line, $<HTMLButtonElement>('button.repository-tree-toggle', { type: 'button', 'aria-label': node.name }));
		const icon = append(line, $('span'));
		const texts = append(line, $('.repository-tree-texts'));
		const first = append(texts, $('.repository-tree-line'));
		append(first, $('span.repository-tree-name', {}, node.name));
		const state = append(first, $('span.repository-tree-state'));
		const note = append(texts, $('.repository-tree-note'));
		const again = append(line, $<HTMLButtonElement>('button.workspace-git-button.repository-tree-again', { type: 'button', title: 'Get this repository, and those inside it' }, 'Try Again'));
		const logButton = append(line, $<HTMLButtonElement>('button.workspace-git-button.repository-tree-log-button', { type: 'button' }, 'Show Log'));
		const raw = append(element, $('pre.git-remote-raw.repository-tree-raw'));
		const logPanel = append(element, $('.repository-tree-log'));
		const copy = append(logPanel, copyIconButton('git-remote-copy', 'Copy the whole log'));
		copy.onclick = () => this.copy(node.log).then(() => showCopied(copy), () => showCopied(copy, false));
		const log = append(logPanel, $('pre', { 'aria-label': `Log of ${node.name}`, tabindex: '0' }));
		const children = append(element, $('.repository-tree-children'));
		const row: IRow = { element, toggle, icon, state, note, raw, logButton, logPanel, log, again, children, drawn: [] };
		this.rows.set(node, row);
		this.open(node, false);
		toggle.onclick = texts.onclick = () => this.open(node, !element.classList.contains('open'));
		logButton.onclick = () => {
			const shown = element.classList.toggle('with-log');
			logButton.textContent = shown ? 'Hide Log' : 'Show Log';
			this.updateLog(node, row);
			log.scrollTop = log.scrollHeight;
			this.list.scrollTop += Math.max(0, shown ? logPanel.getBoundingClientRect().bottom - this.list.getBoundingClientRect().bottom + 10 : 0);
		};
		again.onclick = () => { void this.run(node); };
		this.updateRow(node);
	}

	private open(node: IRepositoryNode, open: boolean): void {
		const row = this.rows.get(node)!;
		row.element.classList.toggle('open', open);
		// (the whole note and git's text take more room: they only appear with a click, or when all is done)
		row.element.classList.toggle('whole', open && isProblem(node));
		row.raw.textContent = node.raw ?? '';
		row.toggle.setAttribute('aria-expanded', String(open));
		row.toggle.className = `repository-tree-toggle ${ThemeIcon.asClassName(open ? Codicon.chevronDown : Codicon.chevronRight)}`;
	}

	private update(node: IRepositoryNode): void {
		for (let at: IRepositoryNode | undefined = node; at; at = at.upper) {
			this.updateRow(at);
		}
		this.updateSummary();
	}

	private updateRow(node: IRepositoryNode): void {
		const row = this.rows.get(node);
		if (!row) {
			return; // (it is drawn together with the one above it)
		}
		const below = inside(node), failed = below.filter(n => n.state === 'failed').length;
		const [icon, text] = STATES[node.state], failedInside = failed > 0 && node.state !== 'failed';
		row.element.classList.toggle('failed', node.state === 'failed');
		row.element.classList.toggle('failed-inside', failedInside);
		row.icon.className = `repository-tree-icon ${node.state} ${ThemeIcon.asClassName(failedInside && node.state === 'done' ? Codicon.warning : icon)}`;
		row.state.textContent = failedInside ? `${text}, but ${failed} inside failed` : below.length ? `${text} (${below.length} inside)` : text;
		row.note.textContent = node.note;
		row.note.title = node.note;
		if (row.drawn !== node.children) {
			row.drawn.flatMap(c => [c, ...inside(c)]).forEach(old => this.rows.delete(old));
			row.children.replaceChildren();
			row.drawn = node.children;
			for (const child of node.children) {
				this.addRow(row.children, child);
			}
		}
		if (!isProblem(node)) {
			row.element.classList.remove('whole'); // (it was tried again: the old reason is gone)
		}
		row.element.classList.toggle('leaf', node.children.length === 0 && !isProblem(node));
		this.updateLog(node, row);
		this.updateButton(node, row);
	}

	private updateLog(node: IRepositoryNode, { element, log }: IRow): void {
		if (element.classList.contains('with-log') && log.textContent !== node.log) {
			const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
			log.textContent = node.log;
			if (atEnd) {
				log.scrollTop = log.scrollHeight;
			}
		}
	}

	private updateButton(node: IRepositoryNode, { again }: IRow): void {
		const upperIsThere = !node.upper || node.upper.state === 'done' || node.upper.state === 'skipped';
		again.style.visibility = !this.running && upperIsThere && ['failed', 'skipped', 'stopped'].includes(node.state) ? '' : 'hidden';
	}

	private updateButtons(): void {
		this.stopButton.style.visibility = this.running ? '' : 'hidden';
		for (const [node, row] of this.rows) {
			this.updateButton(node, row);
		}
	}

	private updateSummary(): void {
		const all = [this.tree.root, ...inside(this.tree.root)], count = (state: RepositoryState) => all.filter(n => n.state === state).length;
		const repositories = (n: number) => `${n} ${n === 1 ? 'repository' : 'repositories'}`;
		if (this.running) {
			this.summary.textContent = `${all.length - count('waiting') - count('working')} of ${repositories(all.length)} done. More can appear: each one says what is in it.`;
			return;
		}
		const others = ([['failed', 'failed'], ['notFetched', 'not fetched because of that'], ['skipped', 'skipped'], ['stopped', 'stopped']] as const).flatMap(([state, text]) => count(state) ? [`${count(state)} ${text}`] : []);
		this.summary.textContent = others.length ? `${repositories(all.length)}: ${count('done')} done, ${others.join(', ')}.` : all.length === 1 ? 'Done. There are no Git repositories inside.' : `All ${repositories(all.length)} are done.`;
	}

	/** Opens every row that failed or was skipped, and goes to the first one that failed. */
	private showProblems(): void {
		let first: HTMLElement | undefined;
		for (const node of [this.tree.root, ...inside(this.tree.root)].filter(isProblem)) {
			for (let at: IRepositoryNode | undefined = node; at; at = at.upper) {
				this.open(at, true);
			}
			first ??= node.state === 'failed' ? this.rows.get(node)!.element : undefined;
		}
		if (first) {
			this.list.scrollTop += first.getBoundingClientRect().top - this.list.getBoundingClientRect().top - 60;
		}
	}
}
