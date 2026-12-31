/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import './media/agentMemory.css';
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IAgentMemoryService, IMemoryRecord, MEMORY_TYPES, MemoryFolderStore, MemoryScope, memoryScopeWords, parseChatSource } from '../common/agentMemory.js';
import { IChatMemoryGroup, IChatMemoryItem } from './agentChatMemory.js';
import {
	buildCleanupRequest, describeCleanupSuggestion, findNearDuplicateNames, findStaleMentions, IMemoryMentionProblem, MEMORY_CLEANUP_SYSTEM_PROMPT, MemoryCleanupSuggestion,
	needsCleanupSuggestion, parseCleanupSuggestions
} from '../common/agentMemoryCheck.js';

/** What the Memory panel needs from the Agent Central it lives in. */
export interface IAgentMemoryPanelHost {
	/** Opens the chat `sessionId`; false when that chat no longer exists. */
	openChat(sessionId: string): boolean;
	/**
	 * CI-222: the groups to show for the chat on screen: where its memory goes, Shared, and its linked workspace (not with
	 * `onlyHere`: "Show memories" of the chip).
	 */
	groups(onlyHere: boolean): Promise<IChatMemoryGroup[]>;
	/** CI-222: the exact files of this chat's memories in a place ("Delete all of this chat here" names them). */
	chatMemoryFiles(key: string): Promise<string[]>;
	deleteChatMemories(key: string): Promise<number>;
	/** CI-222: Disconnect / Reconnect a place or one memory from this chat (the files stay). */
	setPlaceDisconnected(key: string, off: boolean): void;
	setMemoryOff(store: MemoryFolderStore, name: string, off: boolean): void;
	/** The top of the panel inside the Agent Central element (below its header). */
	top(): number;
	/** CI-162: one plain call of the chat's model (Check memories' clean-up suggestion); throws the original error. */
	askModel(systemPrompt: string, userMessage: string, token: CancellationToken): Promise<string>;
}

/** A part of the panel that is on screen: it stays as long as it looks the same. */
interface IShownPart {
	readonly element: HTMLElement;
	readonly look: string;
	readonly listeners: DisposableStore;
	readonly editing?: boolean;
	focus?: () => void;
}

interface IShownGroup extends IShownPart {
	readonly title: HTMLElement;
	/** The last element before the memories. */
	readonly end: Element;
	items: Map<string, IShownPart>;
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
	/** The groups and memories on screen, by group and by name (UI-265). */
	private readonly shownGroups = new Map<string, IShownGroup>();
	private readonly _onDidChangeOpen = this._register(new Emitter<boolean>());
	readonly onDidChangeOpen = this._onDidChangeOpen.event;

	private openState = false;
	/** `${scope}/${name}` of the memories shown expanded, and the one being edited. */
	private readonly expanded = new Set<string>();
	private editing: string | undefined;
	private renderToken = 0;
	/** CI-162: the memory View (from a chat's "Memory updated" line) asked for; scrolled to after the next refresh. */
	private revealKey: string | undefined;
	private readonly notice: HTMLElement;
	private readonly checkArea: HTMLElement;
	private readonly checkDisposables = this._register(new DisposableStore());
	private checkCts: CancellationTokenSource | undefined;
	/** `${scope}/${name}` -> the item element of the last render (View scrolls to it). */
	private readonly itemElements = new Map<string, HTMLElement>();
	/** CI-222: only where this chat saves and Shared ("Show memories" of the chip). */
	private onlyHere = false;

	constructor(
		parent: HTMLElement,
		private readonly host: IAgentMemoryPanelHost,
		@IAgentMemoryService private readonly memory: IAgentMemoryService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@ICustomModulesService private readonly customModulesService: ICustomModulesService,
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
		help.textContent = 'Notes the AI keeps between chats, one file each. Say "remember ..." or "forget ..." in a chat, or manage them here. A private memory is read by the AI only after you allow it.';
		this.offNote = append(this.element, $('.agent-memory-off-note'));
		this.offNote.textContent = 'Memory is off: the AI does not read or save memories. Your notes below are kept.';

		// CI-162: "Check memories" (flags mentions of tickets / templates that are gone; asks the AI for a clean-up suggestion
		// the user applies item by item) and the notice of a memory View could not find
		const tools = append(this.element, $('.agent-memory-tools'));
		const check = append(tools, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-check-btn', { type: 'button', title: 'Look for memories that mention tickets or templates that no longer exist, and for memories that could be merged. Nothing changes until you click Apply.', 'aria-label': 'Check memories' }));
		append(check, $('span' + ThemeIcon.asCSSSelector(Codicon.checklist)));
		append(check, $('span.centered-chat-header-btn-label', {}, 'Check memories'));
		this._register(addDisposableListener(check, 'click', e => { e.stopPropagation(); this.checkMemories(); }));
		this.notice = append(this.element, $('.agent-memory-notice', { role: 'status' }));
		this.notice.style.display = 'none';
		this.checkArea = append(this.element, $('.agent-memory-check'));
		this.checkArea.style.display = 'none';

		this.body = append(this.element, $('.agent-memory-body'));
		this._register(this.memory.onDidChange(() => {
			if (this.openState) {
				this.refresh();
			}
		}));
		// clicks inside the panel never reach Agent Central (it closes its dropdowns on outside clicks)
		this._register(addDisposableListener(this.element, 'click', e => e.stopPropagation()));
		this._register(toDisposable(() => this.shownGroups.forEach(g => { g.items.forEach(item => item.listeners.dispose()); g.listeners.dispose(); })));
	}

	get isOpen(): boolean {
		return this.openState;
	}

	open(onlyHere = false): void {
		this.onlyHere = onlyHere;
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
		this.checkCts?.cancel();
		this._onDidChangeOpen.fire(false);
	}

	/**
	 * CI-162: opens the panel on one memory (the chat's "Memory updated" line, View): it is shown open and scrolled into
	 * view; when it does not exist (deleted), a plain notice says so.
	 */
	reveal(scope: MemoryScope, name: string, _workspaceId?: string): void {
		const key = `${scope}/${name}`;
		this.expanded.add(key);
		this.revealKey = key;
		if (this.openState) {
			this.refresh();
		} else {
			this.open();
		}
	}

	toggle(): void {
		if (this.openState) {
			this.close();
		} else {
			this.open();
		}
	}

	/** CI-222: shows the lists again when the panel is open (the chat's place changed). */
	refreshIfOpen(): void {
		if (this.openState) {
			void this.refresh();
		}
	}

	/** Reads both scopes again and shows them: what did not change, and the memory that is being edited, stay as they are (UI-265). */
	async refresh(): Promise<void> {
		const token = ++this.renderToken;
		const enabled = this.memory.isEnabled();
		this.enabledBox.checked = enabled;
		this.element.classList.toggle('memory-off', !enabled);
		this.offNote.style.display = enabled ? 'none' : 'block';
		const groups = await this.host.groups(this.onlyHere).catch(err => [{ key: 'chat', scope: 'chat' as MemoryScope, label: 'This chat', memories: [] as IMemoryRecord[], error: `Could not read the memories. Original error: ${(err as Error)?.message || err}`, here: true }] as IChatMemoryGroup[]);
		if (token !== this.renderToken) {
			return;
		}
		this.itemElements.clear();
		const before = new Map(this.shownGroups);
		this.shownGroups.clear();
		const typing = this.element.ownerDocument.activeElement as HTMLElement | null;
		// what the user looks at stays where it is: the memory that is edited, else the first ones in view
		const view = this.body.getBoundingClientRect();
		const tops = this.body.scrollTop || this.editing ? [...before.values()].flatMap(g => [...g.items.values()]).map(({ element, editing }) => ({ element, editing, rect: element.getBoundingClientRect() }))
			.filter(({ rect }) => rect.height && rect.bottom > view.top && rect.top < view.bottom).sort((a, b) => Number(!!b.editing) - Number(!!a.editing) || a.rect.top - b.rect.top) : [];
		let last: Element | undefined;
		const place = (parent: HTMLElement, element: HTMLElement, after: Element | undefined) => {
			if (after ? after.nextElementSibling !== element : parent.firstElementChild !== element) {
				if (after) {
					after.after(element);
				} else {
					parent.prepend(element);
				}
			}
		};
		for (const g of groups) {
			const old = before.get(g.key);
			const look = JSON.stringify([g.scope, g.label, g.here, g.linked, g.disconnected, g.error, g.store?.folder.fsPath, !g.memories.length, g.memories.some(m => m.mine)]);
			let group = old?.look === look ? old : undefined;
			if (group) {
				before.delete(g.key);
				group.title.textContent = `${g.label} (${g.memories.length})`;
			} else {
				group = this.renderGroup(g, look);
			}
			this.shownGroups.set(g.key, group);
			place(this.body, group.element, last);
			last = group.element;
			const items = old?.items ?? new Map<string, IShownPart>();
			group.items = new Map();
			let lastItem: Element = group.end;
			for (const m of g.error ? [] : g.memories) {
				const key = `${m.scope}/${m.name}`, was = items.get(m.name), editing = this.editing === key;
				const itemLook = JSON.stringify([m, this.expanded.has(key), editing, g.store?.folder.fsPath]);
				const item = was && (was.look === itemLook || editing && was.editing) ? was : this.renderItem(g.store!, m, itemLook, editing);
				if (item === was) {
					items.delete(m.name);
				}
				group.items.set(m.name, item);
				this.itemElements.set(key, item.element);
				place(group.element, item.element, lastItem);
				lastItem = item.element;
				item.focus?.();
				item.focus = undefined;
			}
			for (const [name, item] of items) {
				if (item.editing && this.editing === `${g.scope}/${name}`) {
					// deleted elsewhere while it is edited: what is typed stays until Save (which says so) or Cancel
					group.items.set(name, item);
					lastItem.after(item.element);
					lastItem = item.element;
				} else {
					item.listeners.dispose();
					item.element.remove();
				}
			}
		}
		for (const old of before.values()) {
			old.items.forEach(item => { if (!item.element.isConnected || old.element.contains(item.element)) { item.listeners.dispose(); } });
			old.listeners.dispose();
			old.element.remove();
		}
		if (typing && this.body.contains(typing) && this.element.ownerDocument.activeElement !== typing) {
			typing.focus({ preventScroll: true }); // its group was drawn again
		}
		const held = tops.find(({ element }) => this.body.contains(element));
		if (held) {
			this.body.scrollTop += held.element.getBoundingClientRect().top - held.rect.top;
		}
		const reveal = this.revealKey;
		this.revealKey = undefined;
		if (reveal) {
			this.notice.style.display = 'none';
			this.itemElements.forEach(item => item.classList.remove('revealed'));
			const [scope, name] = [reveal.slice(0, reveal.indexOf('/')), reveal.slice(reveal.indexOf('/') + 1)];
			const el = this.itemElements.get(`${scope}/${name}`);
			if (el) {
				el.classList.add('revealed');
				el.scrollIntoView({ block: 'nearest' });
			} else {
				this.expanded.delete(reveal);
				this.notice.textContent = `There is no ${memoryScopeWords(scope as MemoryScope)} memory named "${name}" now (it was deleted or renamed).`;
				this.notice.style.display = 'block';
			}
		}
	}

	private renderGroup(g: IChatMemoryGroup, look: string): IShownGroup {
		const listeners = new DisposableStore();
		const group = $('.agent-memory-group', { 'data-scope': g.scope, 'data-group': g.key });
		const gh = append(group, $('.agent-memory-group-header'));
		const title = append(gh, $('span.agent-memory-group-title', {}, `${g.label} (${g.memories.length})`));
		if (g.here) {
			append(gh, $('span.agent-memory-group-here', { title: 'New memories of this chat that are about no workspace go here (the "Memory" chip under the input)' }, 'Base of this chat'));
		}
		if (g.linked) {
			append(gh, $('span.agent-memory-group-here', { title: 'The workspace this chat is linked to now (the "Workspace" chip)' }, 'Linked now'));
		}
		if (g.disconnected) {
			append(gh, $('span.agent-memory-group-off', { title: 'This chat does not read or save memories here. The files are kept.' }, 'Disconnected'));
		}
		if (g.store) {
			// CI-222: the whole path on its own muted line (wrapped, never cut) with an icon-only Copy of it
			const fsPath = g.store.folder.fsPath;
			const pathRow = append(group, $('.agent-memory-group-path'));
			const folder = append(pathRow, $('span.agent-memory-group-folder', { title: fsPath }));
			folder.textContent = fsPath;
			const copyPath = append(pathRow, copyIconButton('centered-chat-header-btn agent-memory-copy-path', `Copy the path ${fsPath}`));
			listeners.add(addDisposableListener(copyPath, 'click', async e => {
				e.stopPropagation();
				try {
					await this.clipboardService.writeText(fsPath);
					showCopied(copyPath);
				} catch {
					showCopied(copyPath, false);
				}
			}));
		}
		group.classList.toggle('disconnected', !!g.disconnected);
		this.renderPlaceActions(group, g, listeners);
		if (g.error) {
			append(group, $('.agent-memory-error', {}, g.error));
		} else if (g.memories.length === 0) {
			append(group, $('.agent-memory-empty', {}, g.here ? 'No memories here yet.' : g.scope === 'user' ? 'No shared memories yet.' : 'No workspace memories yet.'));
		}
		return { element: group, look, listeners, title, end: group.lastElementChild!, items: new Map() };
	}

	// ---------------------------------------------------------------------------------------------------------------
	// CI-162: Check memories
	// ---------------------------------------------------------------------------------------------------------------

	/** The ticket IDs and template names that exist now (for the stale-mention check). */
	private async knownNames(): Promise<{ codes: Set<string>; tickets: Set<string>; templates: Set<string>; complete: boolean }> {
		const tickets = new Set<string>();
		const codes = new Set<string>();
		let complete = true;
		try {
			const index = await this.workspacesExplorerService.getTicketSearchIndex();
			for (const e of index.entries) {
				if (e.ticketId) {
					tickets.add(e.ticketId.toUpperCase());
				}
			}
			complete = !index.truncated;
		} catch {
			complete = false;
		}
		try {
			for (const w of await this.workspacesExplorerService.getWorkspaces()) {
				const code = w.code || await this.workspacesExplorerService.resolveWorkspaceCode(w.uri).catch(() => '');
				if (code) {
					const c = code.toUpperCase().replace(/-0000$/, '');
					codes.add(c);
					tickets.add(`${c}-0000`);
				}
			}
		} catch { /* the index has the tickets */ }
		const templates = new Set<string>();
		try {
			for (const m of [...await this.customModulesService.getCustomModules(), ...this.customModulesService.getSystemModules()]) {
				templates.add(String(m.name || '').toLowerCase());
				templates.add(String(m.id || '').toLowerCase());
			}
		} catch { /* none */ }
		return { codes, tickets, templates, complete };
	}

	private async checkMemories(): Promise<void> {
		this.checkCts?.cancel();
		const cts = this.checkCts = new CancellationTokenSource();
		this.checkDisposables.clear();
		clearNode(this.checkArea);
		this.checkArea.style.display = 'flex';
		const head = append(this.checkArea, $('.agent-memory-check-head'));
		append(head, $('span.agent-memory-check-title', {}, 'Check memories'));
		const hide = append(head, $<HTMLButtonElement>('button.centered-chat-summary-view-btn.agent-memory-check-hide', { type: 'button', title: 'Hide the results of the check' }, 'Hide'));
		this.checkDisposables.add(addDisposableListener(hide, 'click', e => { e.stopPropagation(); cts.cancel(); this.checkArea.style.display = 'none'; }));
		const status = append(this.checkArea, $('.agent-memory-check-status'));
		append(status, $('span.codicon.codicon-loading.codicon-modifier-spin'));
		append(status, $('span', {}, 'Checking the memories...'));
		const list = append(this.checkArea, $('.agent-memory-check-list'));

		const scopes: { scope: MemoryScope; label: string; memories: IMemoryRecord[]; store: MemoryFolderStore }[] = [];
		for (const g of await this.host.groups(false).catch(() => [] as IChatMemoryGroup[])) {
			if (g.store) {
				scopes.push({ scope: g.scope, label: g.label, memories: g.memories.filter(m => !m.private), store: g.store });
			}
		}
		const known = await this.knownNames();
		if (cts.token.isCancellationRequested) {
			return;
		}
		// 1. mentions of tickets / templates that no longer exist
		const problems: IMemoryMentionProblem[] = findStaleMentions(scopes.flatMap(x => x.memories), {
			isWorkspaceCode: code => known.codes.has(code.toUpperCase()),
			ticketExists: id => known.tickets.has(id.toUpperCase()),
			templateExists: name => known.templates.has(name.toLowerCase()),
			ticketsComplete: known.complete
		});
		for (const p of problems) {
			const row = append(list, $('.agent-memory-check-item.agent-memory-check-problem', { 'data-name': p.name, 'data-mention': p.mention }));
			append(row, $('span' + ThemeIcon.asCSSSelector(Codicon.warning)));
			const text = append(row, $('span.agent-memory-check-text'));
			text.textContent = `${memoryScopeWords(p.scope)} / ${p.name}: ${p.text}`;
			const view = append(row, $<HTMLButtonElement>('button.centered-chat-summary-view-btn.agent-memory-check-view', { type: 'button', title: 'Open this memory below to edit or delete it' }, 'View'));
			this.checkDisposables.add(addDisposableListener(view, 'click', e => { e.stopPropagation(); this.reveal(p.scope, p.name); }));
		}
		// 2. a clean-up suggestion of the AI when an index is long or names are nearly the same
		let asked = 0;
		for (const sc of scopes) {
			const groups = findNearDuplicateNames(sc.memories.map(m => m.name));
			const need = needsCleanupSuggestion(sc.memories.length, groups);
			if (!need.needed) {
				continue;
			}
			asked++;
			const section = append(list, $('.agent-memory-check-suggestion', { 'data-scope': sc.scope }));
			append(section, $('.agent-memory-check-subtitle', {}, `Clean-up suggestion for ${sc.label}`));
			append(section, $('.agent-memory-check-reason', {}, need.reason));
			const wait = append(section, $('.agent-memory-check-status'));
			append(wait, $('span.codicon.codicon-loading.codicon-modifier-spin'));
			append(wait, $('span', {}, 'Asking the AI model for a suggestion...'));
			let suggestions: MemoryCleanupSuggestion[];
			try {
				const reply = await this.host.askModel(MEMORY_CLEANUP_SYSTEM_PROMPT, buildCleanupRequest(sc.label, sc.memories, need.reason), cts.token);
				if (cts.token.isCancellationRequested) {
					return;
				}
				suggestions = parseCleanupSuggestions(reply, sc.memories.map(m => m.name));
			} catch (err) {
				if (cts.token.isCancellationRequested) {
					return;
				}
				wait.remove();
				append(section, $('.agent-memory-error', { role: 'alert' }, `Could not get a clean-up suggestion from the AI model.\nOriginal error: ${(err as Error)?.message || err}`));
				continue;
			}
			wait.remove();
			if (!suggestions.length) {
				append(section, $('.agent-memory-empty', {}, 'The AI model suggests no change.'));
				continue;
			}
			append(section, $('.agent-memory-help', {}, 'Nothing changes until you click Apply on an item.'));
			for (const sug of suggestions) {
				this.renderSuggestion(section, sc.store, sc.memories, sug);
			}
		}
		status.textContent = '';
		const done = problems.length || asked
			? `${problems.length} ${problems.length === 1 ? 'memory mention needs' : 'memory mentions need'} a look${asked ? `; ${asked} clean-up ${asked === 1 ? 'suggestion' : 'suggestions'} below` : ''}.`
			: 'No problems found: every ticket and template the memories mention exists, and no names are nearly the same.';
		append(status, $('span' + ThemeIcon.asCSSSelector(problems.length || asked ? Codicon.info : Codicon.check)));
		append(status, $('span.agent-memory-check-summary', {}, done));
	}

	private renderSuggestion(parent: HTMLElement, store: MemoryFolderStore, memories: readonly IMemoryRecord[], sug: MemoryCleanupSuggestion): void {
		const row = append(parent, $('.agent-memory-check-item.agent-memory-suggestion-item', { 'data-action': sug.action }));
		const text = append(row, $('.agent-memory-check-text'));
		text.textContent = `${sug.id}. ${describeCleanupSuggestion(sug)}`;
		if (sug.action === 'merge') {
			append(row, $('pre.agent-memory-item-body.agent-memory-suggestion-body', {}, sug.body));
		}
		const actions = append(row, $('.agent-memory-item-actions'));
		const mk = (icon: ThemeIcon, label: string, cls: string) => {
			const b = append(actions, $<HTMLButtonElement>(`button.centered-chat-header-btn.${cls}`, { type: 'button', 'aria-label': `${label} suggestion ${sug.id}` }));
			append(b, $('span' + ThemeIcon.asCSSSelector(icon)));
			append(b, $('span.centered-chat-header-btn-label', {}, label));
			return b;
		};
		const apply = mk(Codicon.check, 'Apply', 'agent-memory-suggestion-apply');
		const skip = mk(Codicon.close, 'Skip', 'agent-memory-suggestion-skip');
		const result = (words: string, error = false) => {
			actions.remove();
			row.classList.add(error ? 'failed' : 'answered');
			append(row, $(error ? '.agent-memory-error' : '.agent-memory-check-result', { role: error ? 'alert' : 'status' }, words));
		};
		this.checkDisposables.add(addDisposableListener(skip, 'click', e => { e.stopPropagation(); result('Skipped: nothing changed.'); }));
		this.checkDisposables.add(addDisposableListener(apply, 'click', async e => {
			e.stopPropagation();
			apply.disabled = skip.disabled = true;
			if (sug.action === 'delete') {
				const r = await this.memory.writeIn(store, { action: 'delete', name: sug.name });
				result(r.ok ? `Applied: deleted ${sug.name}.` : r.error, !r.ok);
				return;
			}
			const exists = memories.some(m => m.name === sug.into);
			const w = await this.memory.writeIn(store, { action: exists ? 'update' : 'add', name: sug.into, description: sug.description, type: sug.type, body: sug.body, source: `Merged by "Check memories" from ${sug.names.join(', ')}` });
			if (!w.ok) {
				result(w.error, true);
				return;
			}
			const failed: string[] = [];
			for (const n of sug.names.filter(x => x !== sug.into)) {
				const d = await this.memory.writeIn(store, { action: 'delete', name: n });
				if (!d.ok) {
					failed.push(`${n}: ${d.error}`);
				}
			}
			result(failed.length ? `Saved "${sug.into}", but could not delete: ${failed.join('; ')}` : `Applied: ${sug.names.join(', ')} merged into "${sug.into}".`, failed.length > 0);
		}));
	}

	private renderItem(store: MemoryFolderStore, m: IChatMemoryItem, look: string, editing: boolean): IShownPart {
		const key = `${m.scope}/${m.name}`;
		const open = this.expanded.has(key);
		const item = $('.agent-memory-item', { 'data-name': m.name });
		const listeners = new DisposableStore();
		const shown: IShownPart = { element: item, look, listeners, editing };
		item.classList.toggle('open', open);
		const head = append(item, $<HTMLButtonElement>('button.agent-memory-item-head', { type: 'button', 'aria-expanded': String(open), title: open ? 'Hide the full text' : 'Show the full text' }));
		append(head, $('span.agent-memory-item-chevron' + ThemeIcon.asCSSSelector(open ? Codicon.chevronDown : Codicon.chevronRight)));
		const info = append(head, $('.agent-memory-item-info'));
		const line1 = append(info, $('.agent-memory-item-line'));
		append(line1, $('span.agent-memory-item-name', {}, m.name));
		append(line1, $(`span.agent-memory-item-type.type-${m.type}`, {}, m.type));
		if (m.off) {
			// CI-222: disconnected from this chat (the file stays)
			item.classList.add('disconnected');
			append(line1, $('span.agent-memory-group-off', { title: 'This chat does not read this memory. The file is kept.' }, 'Disconnected'));
		}
		if (m.private) {
			// CI-222: a private memory (the AI reads it only after the user allowed it)
			const badge = append(line1, $('span.agent-memory-item-private', { title: 'Private: the AI sees only that it exists; it reads it only after you allow it (PIN or Touch ID)' }));
			append(badge, $('span' + ThemeIcon.asCSSSelector(Codicon.lock)));
			append(badge, $('span', {}, 'Private'));
		}
		append(info, $('.agent-memory-item-desc', { title: m.description }, m.description));
		append(info, $('.agent-memory-item-meta', {}, `Updated ${m.updated || 'unknown'}`));
		listeners.add(addDisposableListener(head, 'click', () => {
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
			return shown;
		}
		const detail = append(item, $('.agent-memory-item-detail'));
		const chat = parseChatSource(m.source);
		const source = append(detail, $('.agent-memory-item-source'));
		append(source, $('span.agent-memory-label', {}, 'Source: '));
		if (chat) {
			const link = append(source, $<HTMLButtonElement>('button.agent-memory-source-link', { type: 'button', title: 'Open this chat' }));
			append(link, $('span' + ThemeIcon.asCSSSelector(Codicon.commentDiscussion)));
			append(link, $('span', {}, `Chat "${chat.title}" ${chat.date}`));
			listeners.add(addDisposableListener(link, 'click', () => {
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
			shown.focus = this.renderEditor(detail, store, m, listeners);
			return shown;
		}
		append(detail, $('pre.agent-memory-item-body', {}, m.body));
		const actions = append(detail, $('.agent-memory-item-actions'));
		const button = (icon: ThemeIcon, label: string, cls: string, run: () => void) => {
			const b = append(actions, $<HTMLButtonElement>(`button.centered-chat-header-btn.${cls}`, { type: 'button', 'aria-label': `${label} memory ${m.name}` }));
			append(b, $('span' + ThemeIcon.asCSSSelector(icon)));
			const text = append(b, $('span.centered-chat-header-btn-label', {}, label));
			listeners.add(addDisposableListener(b, 'click', e => { e.stopPropagation(); run(); }));
			return text;
		};
		button(Codicon.edit, 'Edit', 'agent-memory-edit', () => { this.editing = key; this.refresh(); });
		// CI-222: Private on / off (written as `private: true` in the file)
		button(m.private ? Codicon.unlock : Codicon.lock, m.private ? 'Not private' : 'Private', m.private ? 'agent-memory-unprivate' : 'agent-memory-private', async () => {
			const r = await store.setPrivate(m.name, !m.private);
			if (!r.ok) {
				this.showError(detail, r.error);
				return;
			}
			this.memory.notifyChanged();
		}).parentElement!.title = m.private ? 'The AI may list and read this memory again' : 'The AI sees only that it exists and reads it only after you allow it (PIN or Touch ID)';
		// CI-222: Disconnect (this chat stops using it; the file stays) is a different button from Delete (the file goes)
		button(m.off ? Codicon.plug : Codicon.debugDisconnect, m.off ? 'Reconnect' : 'Disconnect from this chat', m.off ? 'agent-memory-reconnect' : 'agent-memory-disconnect', () => {
			this.host.setMemoryOff(store, m.name, !m.off);
		}).parentElement!.title = m.off ? 'This chat may read this memory again' : 'This chat stops reading this memory. The file is kept; Reconnect brings it back.';
		// UI-177: the copy icon only (the whole memory file)
		const copyBtn = append(actions, copyIconButton('centered-chat-header-btn agent-memory-copy', `Copy memory ${m.name}`));
		listeners.add(addDisposableListener(copyBtn, 'click', async e => {
			e.stopPropagation();
			const raw = await store.readRaw(m.name).catch(() => undefined);
			try {
				await this.clipboardService.writeText(raw ?? m.body);
				showCopied(copyBtn);
			} catch {
				showCopied(copyBtn, false);
			}
		}));
		button(Codicon.trash, 'Delete', 'agent-memory-delete', () => {
			// the confirmation stays inside the panel (a window dialog would open behind the floating Agent Central)
			actions.style.display = 'none';
			const confirm = append(detail, $('.agent-memory-confirm', { role: 'alertdialog' }));
			append(confirm, $('span.agent-memory-confirm-text', {}, `Delete the memory "${m.name}"? The file ${m.file} is removed. This cannot be undone.`));
			const row = append(confirm, $('.agent-memory-item-actions'));
			const yes = append(row, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-confirm-delete', { type: 'button', 'aria-label': `Confirm: delete memory ${m.name}` }));
			append(yes, $('span' + ThemeIcon.asCSSSelector(Codicon.trash)));
			append(yes, $('span.centered-chat-header-btn-label', {}, 'Delete'));
			const no = append(row, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-confirm-cancel', { type: 'button', 'aria-label': `Keep memory ${m.name}` }));
			append(no, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
			append(no, $('span.centered-chat-header-btn-label', {}, 'Cancel'));
			listeners.add(addDisposableListener(no, 'click', e => { e.stopPropagation(); confirm.remove(); actions.style.display = ''; }));
			listeners.add(addDisposableListener(yes, 'click', async e => {
				e.stopPropagation();
				const r = await this.memory.writeIn(store, { action: 'delete', name: m.name });
				if (!r.ok) {
					this.showError(confirm, r.error);
					return;
				}
				this.expanded.delete(key);
				this.refresh();
			}));
			yes.focus();
		});
		return shown;
	}

	/** Returns what puts the cursor into it, for when it is on screen. */
	private renderEditor(parent: HTMLElement, store: MemoryFolderStore, m: IMemoryRecord, listeners: DisposableStore): () => void {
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
		listeners.add(addDisposableListener(cancel, 'click', e => { e.stopPropagation(); this.editing = undefined; this.refresh(); }));
		listeners.add(addDisposableListener(save, 'click', async e => {
			e.stopPropagation();
			const r = await this.memory.writeIn(store, { action: 'update', name: m.name, description: desc.value, type: type.value, body: body.value });
			if (!r.ok) {
				this.showError(form, r.error);
				return;
			}
			this.editing = undefined;
			this.refresh();
		}));
		return () => body.focus();
	}

	/**
	 * CI-222: the actions of a place: Disconnect / Reconnect (not the base: new memories must go somewhere) and "Delete all
	 * of this chat here" (asks first and names exactly the files).
	 */
	private renderPlaceActions(group: HTMLElement, g: IChatMemoryGroup, listeners: DisposableStore): void {
		const row = append(group, $('.agent-memory-item-actions.agent-memory-place-actions'));
		const btn = (icon: ThemeIcon, label: string, cls: string, title: string) => {
			const b = append(row, $<HTMLButtonElement>(`button.centered-chat-header-btn.${cls}`, { type: 'button', title, 'aria-label': `${label}: ${g.label}` }));
			append(b, $('span' + ThemeIcon.asCSSSelector(icon)));
			append(b, $('span.centered-chat-header-btn-label', {}, label));
			return b;
		};
		if (!g.here) {
			const b = g.disconnected
				? btn(Codicon.plug, 'Reconnect', 'agent-memory-place-reconnect', 'This chat may read and save memories here again')
				: btn(Codicon.debugDisconnect, 'Disconnect', 'agent-memory-place-disconnect', 'This chat stops reading and saving memories here. The files are kept; Reconnect brings it back.');
			listeners.add(addDisposableListener(b, 'click', e => {
				e.stopPropagation();
				try {
					this.host.setPlaceDisconnected(g.key, !g.disconnected);
				} catch (err) {
					this.showError(group, (err as Error)?.message || String(err));
				}
			}));
		}
		const mine = g.memories.filter(m => m.mine).length;
		if (!(g.here && g.scope === 'chat' ? g.memories.length : mine)) {
			return;
		}
		const del = btn(Codicon.trash, 'Delete this chat\'s memories here', 'agent-memory-delete-all', 'Delete the memory files this chat saved in this place (asks first and lists them)');
		listeners.add(addDisposableListener(del, 'click', async e => {
			e.stopPropagation();
			const files = await this.host.chatMemoryFiles(g.key).catch(() => [] as string[]);
			if (!files.length) {
				this.showError(group, 'This chat has no memory files here.');
				return;
			}
			row.style.display = 'none';
			const confirm = append(group, $('.agent-memory-confirm.agent-memory-delete-all-confirm', { role: 'alertdialog' }));
			append(confirm, $('span.agent-memory-confirm-text', {}, `Delete these ${files.length} ${files.length === 1 ? 'file' : 'files'}? This cannot be undone.`));
			const list = append(confirm, $('ul.agent-memory-confirm-files'));
			for (const f of files) {
				append(list, $('li', { title: f }, f));
			}
			const actions = append(confirm, $('.agent-memory-item-actions'));
			const yes = append(actions, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-confirm-delete-all', { type: 'button' }));
			append(yes, $('span' + ThemeIcon.asCSSSelector(Codicon.trash)));
			append(yes, $('span.centered-chat-header-btn-label', {}, `Delete ${files.length} ${files.length === 1 ? 'file' : 'files'}`));
			const no = append(actions, $<HTMLButtonElement>('button.centered-chat-header-btn.agent-memory-confirm-cancel', { type: 'button' }));
			append(no, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
			append(no, $('span.centered-chat-header-btn-label', {}, 'Cancel'));
			listeners.add(addDisposableListener(no, 'click', ev => { ev.stopPropagation(); confirm.remove(); row.style.display = ''; }));
			listeners.add(addDisposableListener(yes, 'click', async ev => {
				ev.stopPropagation();
				yes.disabled = true;
				try {
					await this.host.deleteChatMemories(g.key);
				} catch (err) {
					this.showError(confirm, `Could not delete them. Original error: ${(err as Error)?.message || err}`);
					return;
				}
				this.refresh();
			}));
			yes.focus();
		}));
	}

	private readonly errorLines = new WeakMap<HTMLElement, HTMLElement>();

	/** One plain error line at the end of `parent` (replaces the previous one there). */
	private showError(parent: HTMLElement, text: string): void {
		this.errorLines.get(parent)?.remove();
		this.errorLines.set(parent, append(parent, $('.agent-memory-error', { role: 'alert' }, text)));
	}
}
