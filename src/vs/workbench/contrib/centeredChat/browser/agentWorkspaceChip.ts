/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, getWindow } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';

/*
 * UI-201 (ANYAG-0959): the "Workspace: <code>" chip in the line under Agent Central's input, next to the Memory chip
 * (side bar and floating panel; AnyAgent Web has the same chip). It shows the workspace this chat is about; a click
 * opens a menu: Follow the ticket in focus (the default) · each managed workspace · None. The choice is kept with the
 * chat; workspace permissions (CI-217), where its memory goes (CI-222) and the AI's context follow it. It replaces the
 * side bar's read-only CI-217 "Workspace" chip (one control per capability).
 */

export interface IWorkspaceChipState {
	/** The workspace the chat is about now (undefined: none). */
	readonly code?: string;
	/** The chat's own choice: a code, '' for None, undefined: it follows the ticket in focus. */
	readonly choice?: string;
}

export interface IWorkspaceChipHost {
	state(): IWorkspaceChipState;
	workspaces(): Promise<readonly { readonly code: string; readonly name: string }[]>;
	choose(choice: string | undefined): void;
}

export class AgentWorkspaceChip extends Disposable {
	readonly element: HTMLElement;
	private readonly chip: HTMLButtonElement;
	private readonly menu: HTMLElement;
	private readonly menuDisposables = this._register(new DisposableStore());

	constructor(parent: HTMLElement, private readonly host: IWorkspaceChipHost, before?: HTMLElement) {
		super();
		this.element = $('span.agent-central-workspace-chip-wrap');
		parent.insertBefore(this.element, before ?? null);
		this.chip = append(this.element, $<HTMLButtonElement>('button.agent-central-focus-chip.agent-central-workspace-chip', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }));
		this.menu = append(this.element, $('.agent-central-memory-menu.agent-central-workspace-menu', { role: 'menu', 'aria-label': 'Workspace of this chat' }));
		this.menu.style.display = 'none';
		this._register(addDisposableListener(this.chip, 'click', e => {
			e.stopPropagation();
			if (this.menu.style.display === 'none') {
				void this.openMenu();
			} else {
				this.closeMenu();
			}
		}));
		this._register(addDisposableListener(this.menu, 'click', e => e.stopPropagation()));
		this._register(addDisposableListener(getWindow(parent).document, 'click', () => this.closeMenu()));
		this.refresh();
	}

	refresh(): void {
		const s = this.host.state();
		clearNode(this.chip);
		append(this.chip, $('span' + ThemeIcon.asCSSSelector(Codicon.folderLibrary)));
		append(this.chip, $('span.agent-central-focus-chip-label', undefined, 'Workspace'));
		append(this.chip, $('span.agent-central-focus-chip-text', undefined, s.code ?? 'None'));
		append(this.chip, $('span.agent-central-memory-chip-chevron' + ThemeIcon.asCSSSelector(Codicon.chevronDown)));
		this.chip.setAttribute('data-workspace', s.code ?? '');
		this.chip.setAttribute('data-choice', s.choice === undefined ? 'follow' : s.choice === '' ? 'none' : 'chosen');
		this.chip.setAttribute('aria-label', `Workspace: ${s.code ?? 'None'}`);
		this.chip.title = s.choice === undefined
			? `This chat is about ${s.code ? `the workspace ${s.code}` : 'no workspace'} now: it follows the ticket you focus. Click to choose one for this chat.`
			: `This chat is about ${s.code ? `the workspace ${s.code}` : 'no workspace'} (chosen for this chat). Workspace permissions, its memory and the AI's context follow it.`;
	}

	closeMenu(): void {
		if (this.menu.style.display === 'none') {
			return;
		}
		this.menu.style.display = 'none';
		this.chip.setAttribute('aria-expanded', 'false');
		this.menuDisposables.clear();
	}

	private item(text: string, hint: string, cls: string, checked: boolean, run: () => void): void {
		const b = append(this.menu, $<HTMLButtonElement>(`button.agent-central-memory-menu-item.${cls}`, { type: 'button', role: 'menuitemradio', title: hint }));
		b.setAttribute('aria-checked', String(checked));
		append(b, $('span' + ThemeIcon.asCSSSelector(checked ? Codicon.check : Codicon.blank)));
		const words = append(b, $('span.agent-central-memory-menu-words'));
		append(words, $('span.agent-central-memory-menu-text', undefined, text));
		append(words, $('span.agent-central-memory-menu-hint', undefined, hint));
		this.menuDisposables.add(addDisposableListener(b, 'click', e => { e.stopPropagation(); run(); }));
	}

	async openMenu(): Promise<void> {
		this.menuDisposables.clear();
		clearNode(this.menu);
		this.menu.style.display = 'flex';
		this.chip.setAttribute('aria-expanded', 'true');
		const s = this.host.state();
		const head = append(this.menu, $('.agent-central-memory-menu-head'));
		append(head, $('span.agent-central-memory-menu-title', undefined, 'Workspace of this chat'));
		const pick = (choice: string | undefined) => {
			this.host.choose(choice);
			this.closeMenu();
			this.refresh();
		};
		this.item('Follow the ticket in focus', 'The workspace of the ticket you look at', 'agent-central-workspace-follow', s.choice === undefined, () => pick(undefined));
		let list: readonly { readonly code: string; readonly name: string }[] = [];
		try {
			list = await this.host.workspaces();
		} catch { /* none listed */ }
		for (const w of list) {
			this.item(w.code, w.name, 'agent-central-workspace-pick', s.choice === w.code, () => pick(w.code));
		}
		this.item('None', 'This chat is about no workspace', 'agent-central-workspace-none', s.choice === '', () => pick(''));
	}
}
