/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/agentMemory.css';
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IAgentMemoryService, IMemoryRecord, MEMORY_TYPES, MemoryFolderStore, MemoryScope, parseChatSource } from '../common/agentMemory.js';

/** What the Memory panel needs from the Agent Central it lives in. */
export interface IAgentMemoryPanelHost {
	/** Opens the chat `sessionId`; false when that chat no longer exists. */
	openChat(sessionId: string): boolean;
	/** The workspace whose memory the panel shows (undefined: the current workspace). */
	workspaceId(): string | undefined;
	/** The top of the panel inside the Agent Central element (below its header). */
	top(): number;
}

/**
 * CI-161 (ANYAG-0702): the Memory panel of Agent Central (the "Memory" text button in its header). Two groups, User and
 * Workspace; each memory shows its name, description, type and last update; open one to see its full text, Edit it in
 * place (Save / Cancel), Copy its full text or Delete it (after a confirmation in the panel). A memory written from a chat links to
 * that chat. The "Use memory" switch at the top turns long-term memory on or off for the AI.
 */
export class AgentMemoryPanel extends Disposable {

	readonly element: HTMLElement;
	private readonly body: HTMLElement;
	private readonly enabledBox: HTMLInputElement;
	private readonly offNote: HTMLElement;
	private readonly renderDisposables = this._register(new DisposableStore());
	private readonly _onDidChangeOpen = this._register(new Emitter<boolean>());
	readonly onDidChangeOpen = this._onDidChangeOpen.event;

	private openState = false;
	/** `${scope}/${name}` of the memories shown expanded, and the one being edited. */
	private readonly expanded = new Set<string>();
	private editing: string | undefined;
	private renderToken = 0;

	constructor(
		parent: HTMLElement,
		private readonly host: IAgentMemoryPanelHost,
		@IAgentMemoryService private readonly memory: IAgentMemoryService,
		@IClipboardService private readonly clipboardService: IClipboardService,
	) {
		super();
		this.element = append(parent, $('.agent-memory-panel', { role: 'dialog', 'aria-label': 'Memory' }));
		this.element.style.display = 'none';

		const header = append(this.element, $('.agent-memory-panel-header'));
		const title = append(header, $('.agent-memory-panel-title'));
		append(title, $('span' + ThemeIcon.asCSSSelector(Codicon.book)));
		append(title, $('span', {}, 'Memory'));

		const toggle = append(header, $('label.agent-memory-enabled', { title: 'When off, the AI does not read or save memories.' }));
		this.enabledBox = append(toggle, $<HTMLInputElement>('input.agent-memory-enabled-box', { type: 'checkbox' }));
		append(toggle, $('span', {}, 'Use memory'));
		this._register(addDisposableListener(this.enabledBox, 'change', () => this.memory.setEnabled(this.enabledBox.checked)));

		const close = append(header, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-close', { type: 'button', title: 'Close Memory', 'aria-label': 'Close Memory' }));
		append(close, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
		append(close, $('span.centered-chat-header-btn-label', {}, 'Close'));
		this._register(addDisposableListener(close, 'click', e => { e.stopPropagation(); this.close(); }));

		const help = append(this.element, $('.agent-memory-help'));
		help.textContent = 'Notes the AI keeps between chats. Say "remember ..." or "forget ..." in a chat, or manage them here.';
		this.offNote = append(this.element, $('.agent-memory-off-note'));
		this.offNote.textContent = 'Memory is off: the AI does not read or save memories. Your notes below are kept.';

		this.body = append(this.element, $('.agent-memory-body'));
		this._register(this.memory.onDidChange(() => {
			if (this.openState) {
				this.refresh();
			}
		}));
		// clicks inside the panel never reach Agent Central (it closes its dropdowns on outside clicks)
		this._register(addDisposableListener(this.element, 'click', e => e.stopPropagation()));
	}

	get isOpen(): boolean {
		return this.openState;
	}

	open(): void {
		this.element.style.top = `${this.host.top()}px`;
		this.element.style.display = 'flex';
		this.openState = true;
		this._onDidChangeOpen.fire(true);
		this.refresh();
	}

	close(): void {
		if (!this.openState) {
			return;
		}
		this.element.style.display = 'none';
		this.openState = false;
		this.editing = undefined;
		this._onDidChangeOpen.fire(false);
	}

	toggle(): void {
		if (this.openState) {
			this.close();
		} else {
			this.open();
		}
	}

	/** Reads both scopes again and shows them. */
	async refresh(): Promise<void> {
		const token = ++this.renderToken;
		const enabled = this.memory.isEnabled();
		this.enabledBox.checked = enabled;
		this.element.classList.toggle('memory-off', !enabled);
		this.offNote.style.display = enabled ? 'none' : 'block';
		const groups: { scope: MemoryScope; label: string; store?: MemoryFolderStore; memories: IMemoryRecord[]; error?: string }[] = [];
		for (const scope of ['user', 'workspace'] as const) {
			const s = await this.memory.store(scope, scope === 'workspace' ? this.host.workspaceId() : undefined);
			if (!s.ok) {
				groups.push({ scope, label: 'Workspace', memories: [], error: s.error });
				continue;
			}
			let memories: IMemoryRecord[] = [];
			let error: string | undefined;
			try {
				memories = await s.store.list();
			} catch (err) {
				error = `Could not read the memories. Original error: ${(err as Error)?.message || err}`;
			}
			const label = scope === 'user' ? 'User' : `Workspace: ${s.workspace?.name ?? ''}${s.workspace?.code ? ` (${s.workspace.code})` : ''}`;
			groups.push({ scope, label, store: s.store, memories, error });
		}
		if (token !== this.renderToken) {
			return;
		}
		this.renderDisposables.clear();
		clearNode(this.body);
		for (const g of groups) {
			const group = append(this.body, $('.agent-memory-group', { 'data-scope': g.scope }));
			const gh = append(group, $('.agent-memory-group-header'));
			append(gh, $('span.agent-memory-group-title', {}, `${g.label} (${g.memories.length})`));
			if (g.store) {
				const folder = append(gh, $('span.agent-memory-group-folder', { title: g.store.folder.fsPath }));
				folder.textContent = g.store.folder.fsPath;
			}
			if (g.error) {
				append(group, $('.agent-memory-error', {}, g.error));
				continue;
			}
			if (g.memories.length === 0) {
				append(group, $('.agent-memory-empty', {}, g.scope === 'user' ? 'No user memories yet.' : 'No workspace memories yet.'));
				continue;
			}
			for (const m of g.memories) {
				this.renderItem(group, g.store!, m);
			}
		}
	}

	private renderItem(parent: HTMLElement, store: MemoryFolderStore, m: IMemoryRecord): void {
		const key = `${m.scope}/${m.name}`;
		const open = this.expanded.has(key);
		const item = append(parent, $('.agent-memory-item', { 'data-name': m.name }));
		item.classList.toggle('open', open);
		const head = append(item, $<HTMLButtonElement>('button.agent-memory-item-head', { type: 'button', 'aria-expanded': String(open), title: open ? 'Hide the full text' : 'Show the full text' }));
		append(head, $('span.agent-memory-item-chevron' + ThemeIcon.asCSSSelector(open ? Codicon.chevronDown : Codicon.chevronRight)));
		const info = append(head, $('.agent-memory-item-info'));
		const line1 = append(info, $('.agent-memory-item-line'));
		append(line1, $('span.agent-memory-item-name', {}, m.name));
		append(line1, $(`span.agent-memory-item-type.type-${m.type}`, {}, m.type));
		append(info, $('.agent-memory-item-desc', { title: m.description }, m.description));
		append(info, $('.agent-memory-item-meta', {}, `Updated ${m.updated || 'unknown'}`));
		this.renderDisposables.add(addDisposableListener(head, 'click', () => {
			if (open) {
				this.expanded.delete(key);
				if (this.editing === key) {
					this.editing = undefined;
				}
			} else {
				this.expanded.add(key);
			}
			this.refresh();
		}));
		if (!open) {
			return;
		}
		const detail = append(item, $('.agent-memory-item-detail'));
		const chat = parseChatSource(m.source);
		const source = append(detail, $('.agent-memory-item-source'));
		append(source, $('span.agent-memory-label', {}, 'Source: '));
		if (chat) {
			const link = append(source, $<HTMLButtonElement>('button.agent-memory-source-link', { type: 'button', title: 'Open this chat' }));
			append(link, $('span' + ThemeIcon.asCSSSelector(Codicon.commentDiscussion)));
			append(link, $('span', {}, `Chat "${chat.title}" ${chat.date}`));
			this.renderDisposables.add(addDisposableListener(link, 'click', () => {
				if (this.host.openChat(chat.sessionId)) {
					this.close();
				} else {
					this.showError(detail, 'That chat is no longer in the chat history.');
				}
			}));
		} else {
			append(source, $('span', {}, m.source || 'Unknown'));
		}
		append(detail, $('.agent-memory-item-file', { title: m.file }, m.file));

		if (this.editing === key) {
			this.renderEditor(detail, store, m);
			return;
		}
		append(detail, $('pre.agent-memory-item-body', {}, m.body));
		const actions = append(detail, $('.agent-memory-item-actions'));
		const button = (icon: ThemeIcon, label: string, cls: string, run: () => void) => {
			const b = append(actions, $<HTMLButtonElement>(`button.centered-chat-header-btn.${cls}`, { type: 'button', 'aria-label': `${label} memory ${m.name}` }));
			append(b, $('span' + ThemeIcon.asCSSSelector(icon)));
			const text = append(b, $('span.centered-chat-header-btn-label', {}, label));
			this.renderDisposables.add(addDisposableListener(b, 'click', e => { e.stopPropagation(); run(); }));
			return text;
		};
		button(Codicon.edit, 'Edit', 'agent-memory-edit', () => { this.editing = key; this.refresh(); });
		const copyLabel = button(Codicon.copy, 'Copy', 'agent-memory-copy', async () => {
			const raw = await store.readRaw(m.name).catch(() => undefined);
			await this.clipboardService.writeText(raw ?? m.body);
			copyLabel.textContent = 'Copied';
			setTimeout(() => { copyLabel.textContent = 'Copy'; }, 2000);
		});
		button(Codicon.trash, 'Delete', 'agent-memory-delete', () => {
			// the confirmation stays inside the panel (a window dialog would open behind the floating Agent Central)
			actions.style.display = 'none';
			const confirm = append(detail, $('.agent-memory-confirm', { role: 'alertdialog' }));
			append(confirm, $('span.agent-memory-confirm-text', {}, `Delete the memory "${m.name}"? The file ${m.name}.md is removed from ${m.scope === 'user' ? 'User' : 'Workspace'} memory. This cannot be undone.`));
			const row = append(confirm, $('.agent-memory-item-actions'));
			const yes = append(row, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-confirm-delete', { type: 'button', 'aria-label': `Confirm: delete memory ${m.name}` }));
			append(yes, $('span' + ThemeIcon.asCSSSelector(Codicon.trash)));
			append(yes, $('span.centered-chat-header-btn-label', {}, 'Delete'));
			const no = append(row, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-confirm-cancel', { type: 'button', 'aria-label': `Keep memory ${m.name}` }));
			append(no, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
			append(no, $('span.centered-chat-header-btn-label', {}, 'Cancel'));
			this.renderDisposables.add(addDisposableListener(no, 'click', e => { e.stopPropagation(); confirm.remove(); actions.style.display = ''; }));
			this.renderDisposables.add(addDisposableListener(yes, 'click', async e => {
				e.stopPropagation();
				const r = await this.memory.write(m.scope, { action: 'delete', name: m.name }, m.scope === 'workspace' ? this.host.workspaceId() : undefined);
				if (!r.ok) {
					this.showError(confirm, r.error);
					return;
				}
				this.expanded.delete(key);
				this.refresh();
			}));
			yes.focus();
		});
	}

	private renderEditor(parent: HTMLElement, _store: MemoryFolderStore, m: IMemoryRecord): void {
		const form = append(parent, $('.agent-memory-editor'));
		const row = (label: string) => {
			const r = append(form, $('label.agent-memory-editor-row'));
			append(r, $('span.agent-memory-label', {}, label));
			return r;
		};
		const desc = append(row('Description'), $<HTMLInputElement>('input.agent-memory-editor-desc', { type: 'text' }));
		desc.value = m.description;
		const type = append(row('Type'), $<HTMLSelectElement>('select.agent-memory-editor-type'));
		for (const t of MEMORY_TYPES) {
			const o = append(type, $<HTMLOptionElement>('option', { value: t }, t));
			o.selected = t === m.type;
		}
		const body = append(row('Text'), $<HTMLTextAreaElement>('textarea.agent-memory-editor-body', { rows: '6' }));
		body.value = m.body;
		const actions = append(form, $('.agent-memory-item-actions'));
		const save = append(actions, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-save', { type: 'button', 'aria-label': `Save memory ${m.name}` }));
		append(save, $('span' + ThemeIcon.asCSSSelector(Codicon.check)));
		append(save, $('span.centered-chat-header-btn-label', {}, 'Save'));
		const cancel = append(actions, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-cancel', { type: 'button', 'aria-label': `Cancel editing memory ${m.name}` }));
		append(cancel, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
		append(cancel, $('span.centered-chat-header-btn-label', {}, 'Cancel'));
		this.renderDisposables.add(addDisposableListener(cancel, 'click', e => { e.stopPropagation(); this.editing = undefined; this.refresh(); }));
		this.renderDisposables.add(addDisposableListener(save, 'click', async e => {
			e.stopPropagation();
			const r = await this.memory.write(m.scope, { action: 'update', name: m.name, description: desc.value, type: type.value, body: body.value }, m.scope === 'workspace' ? this.host.workspaceId() : undefined);
			if (!r.ok) {
				this.showError(form, r.error);
				return;
			}
			this.editing = undefined;
			this.refresh();
		}));
		body.focus();
	}

	private readonly errorLines = new WeakMap<HTMLElement, HTMLElement>();

	/** One plain error line at the end of `parent` (replaces the previous one there). */
	private showError(parent: HTMLElement, text: string): void {
		this.errorLines.get(parent)?.remove();
		this.errorLines.set(parent, append(parent, $('.agent-memory-error', { role: 'alert' }, text)));
	}
}
