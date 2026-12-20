/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import './media/agentMemory.css';
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IAgentMemoryService, IMemoryRecord, MEMORY_TYPES, MemoryFolderStore, MemoryScope, parseChatSource } from '../common/agentMemory.js';
import {
	buildCleanupRequest, describeCleanupSuggestion, findNearDuplicateNames, findStaleMentions, IMemoryMentionProblem, MEMORY_CLEANUP_SYSTEM_PROMPT, MemoryCleanupSuggestion,
	needsCleanupSuggestion, parseCleanupSuggestions
} from '../common/agentMemoryCheck.js';

/** What the Memory panel needs from the Agent Central it lives in. */
export interface IAgentMemoryPanelHost {
	/** Opens the chat `sessionId`; false when that chat no longer exists. */
	openChat(sessionId: string): boolean;
	/** The workspace whose memory the panel shows (undefined: the current workspace). */
	workspaceId(): string | undefined;
	/** The top of the panel inside the Agent Central element (below its header). */
	top(): number;
	/** CI-162: one plain call of the chat's model (Check memories' clean-up suggestion); throws the original error. */
	askModel(systemPrompt: string, userMessage: string, token: CancellationToken): Promise<string>;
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
	/** CI-162: the memory View (from a chat's "Memory updated" line) asked for; scrolled to after the next refresh. */
	private revealKey: string | undefined;
	private readonly notice: HTMLElement;
	private readonly checkArea: HTMLElement;
	private readonly checkDisposables = this._register(new DisposableStore());
	private checkCts: CancellationTokenSource | undefined;
	/** `${scope}/${name}` -> the item element of the last render (View scrolls to it). */
	private readonly itemElements = new Map<string, HTMLElement>();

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
		help.textContent = 'Notes the AI keeps between chats. Say "remember ..." or "forget ..." in a chat, or manage them here.';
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
		this.itemElements.clear();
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
		const reveal = this.revealKey;
		this.revealKey = undefined;
		this.notice.style.display = 'none';
		if (reveal) {
			const [scope, name] = [reveal.slice(0, reveal.indexOf('/')), reveal.slice(reveal.indexOf('/') + 1)];
			const el = this.itemElements.get(`${scope}/${name}`);
			if (el) {
				el.classList.add('revealed');
				el.scrollIntoView({ block: 'nearest' });
			} else {
				this.expanded.delete(reveal);
				this.notice.textContent = `There is no ${scope === 'user' ? 'User' : 'Workspace'} memory named "${name}" now (it was deleted or renamed).`;
				this.notice.style.display = 'block';
			}
		}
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

		const scopes: { scope: MemoryScope; label: string; memories: IMemoryRecord[]; workspaceId?: string }[] = [];
		for (const scope of ['user', 'workspace'] as const) {
			const workspaceId = scope === 'workspace' ? this.host.workspaceId() : undefined;
			const s = await this.memory.store(scope, workspaceId);
			if (s.ok) {
				scopes.push({ scope, label: scope === 'user' ? 'User memory' : `Workspace memory of "${s.workspace?.name ?? ''}"`, memories: await s.store.list().catch(() => []), workspaceId });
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
			text.textContent = `${p.scope === 'user' ? 'User' : 'Workspace'} / ${p.name}: ${p.text}`;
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
				this.renderSuggestion(section, sc.scope, sc.workspaceId, sc.memories, sug);
			}
		}
		status.textContent = '';
		const done = problems.length || asked
			? `${problems.length} ${problems.length === 1 ? 'memory mention needs' : 'memory mentions need'} a look${asked ? `; ${asked} clean-up ${asked === 1 ? 'suggestion' : 'suggestions'} below` : ''}.`
			: 'No problems found: every ticket and template the memories mention exists, and no names are nearly the same.';
		append(status, $('span' + ThemeIcon.asCSSSelector(problems.length || asked ? Codicon.info : Codicon.check)));
		append(status, $('span.agent-memory-check-summary', {}, done));
	}

	private renderSuggestion(parent: HTMLElement, scope: MemoryScope, workspaceId: string | undefined, memories: readonly IMemoryRecord[], sug: MemoryCleanupSuggestion): void {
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
				const r = await this.memory.write(scope, { action: 'delete', name: sug.name }, workspaceId);
				result(r.ok ? `Applied: deleted ${sug.name}.` : r.error, !r.ok);
				return;
			}
			const exists = memories.some(m => m.name === sug.into);
			const w = await this.memory.write(scope, { action: exists ? 'update' : 'add', name: sug.into, description: sug.description, type: sug.type, body: sug.body, source: `Merged by "Check memories" from ${sug.names.join(', ')}` }, workspaceId);
			if (!w.ok) {
				result(w.error, true);
				return;
			}
			const failed: string[] = [];
			for (const n of sug.names.filter(x => x !== sug.into)) {
				const d = await this.memory.write(scope, { action: 'delete', name: n }, workspaceId);
				if (!d.ok) {
					failed.push(`${n}: ${d.error}`);
				}
			}
			result(failed.length ? `Saved "${sug.into}", but could not delete: ${failed.join('; ')}` : `Applied: ${sug.names.join(', ')} merged into "${sug.into}".`, failed.length > 0);
		}));
	}

	private renderItem(parent: HTMLElement, store: MemoryFolderStore, m: IMemoryRecord): void {
		const key = `${m.scope}/${m.name}`;
		const open = this.expanded.has(key);
		const item = append(parent, $('.agent-memory-item', { 'data-name': m.name }));
		this.itemElements.set(key, item);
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
		// UI-177: the copy icon only (the whole memory file)
		const copyBtn = append(actions, copyIconButton('centered-chat-header-btn agent-memory-copy', `Copy memory ${m.name}`));
		this.renderDisposables.add(addDisposableListener(copyBtn, 'click', async e => {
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
