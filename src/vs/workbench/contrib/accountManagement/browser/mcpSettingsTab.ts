/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/accountSettings.css';
import './media/mcpSettings.css';
import { $, append, isHTMLElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { isNative } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { parsePasted, splitCommandLine } from '../../../../platform/anyagentMcp/common/anyagentMcpCommand.js';
import { IMcpImportSource, readServerEntry } from '../../../../platform/anyagentMcp/common/anyagentMcpFormats.js';
import { takeOutSecrets } from '../../../../platform/anyagentMcp/common/anyagentMcpSecrets.js';
import { describeAccount, describeTarget, stateLabel, toolCount } from '../../../../platform/anyagentMcp/common/anyagentMcpText.js';
import { AnyAgentMcpScope, AnyAgentMcpState, IAnyAgentMcpServerInfo, IMcpServerSpec } from '../../../../platform/anyagentMcp/common/anyagentMcpTypes.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { OtherAiAppsSection } from '../../anyagentMcpServer/browser/otherAiAppsSection.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IAnyAgentMcpResult, IAnyAgentMcpService } from '../../anyagentMcp/common/anyagentMcpService.js';
import { IMcpToolsService } from '../../aiAgent/browser/mcpToolsService.js';
import { accButton, accField, accFilterPill, accIconButton, accPill, AccPillVariant, accSelectWrap } from '../../customModules/browser/componentCardStyles.js';

type AddMode = 'form' | 'paste' | 'import';

/** One row of the list, kept while nothing in it changed, so a live state never moves or redraws the others. */
interface IRow {
	readonly element: HTMLElement;
	readonly buttons: readonly HTMLElement[];
	readonly shown: string;
}

/**
 * CI-310: Settings > MCP Servers. The list with the real state and tools of every server, and three ways to add one:
 * a form, pasted text (JSON or a command of Claude Code or Codex) and an import from programs on this computer.
 */
export class McpSettingsTab extends Disposable {

	private readonly _list = $('div.mcp-list');
	private readonly _allowed = $('div.mcp-allowed');
	private readonly _notice = $('div.mcp-notice', { role: 'status' });
	private readonly _addArea = $('div.mcp-add-area');
	private readonly _rows = new Map<string, IRow>();
	private readonly _expanded = new Set<string>();
	/** What the user is waiting for, per server. */
	private readonly _waiting = new Map<string, string>();
	private readonly _updates = this._register(new MutableDisposable());
	private _addButton: HTMLButtonElement | undefined;
	private _addMode: AddMode | undefined;

	constructor(
		@IAnyAgentMcpService private readonly _mcp: IAnyAgentMcpService,
		@IDialogService private readonly _dialogs: IDialogService,
		@IClipboardService private readonly _clipboard: IClipboardService,
		@ILayoutService private readonly _layout: ILayoutService,
		@IMcpToolsService private readonly _mcpTools: IMcpToolsService,
		@IInstantiationService private readonly _instantiation: IInstantiationService,
	) {
		super();
	}

	render(page: HTMLElement): void {
		const root = append(page, $('div.anyagent-mcp-tab'));
		// Questions of the workbench are drawn in front of the settings while this page is open (mcpSettings.css).
		const workbench = this._layout.activeContainer;
		workbench.classList.add('anyagent-mcp-tab-open');
		this._register(toDisposable(() => workbench.classList.remove('anyagent-mcp-tab-open')));
		this._addButton = accButton(localize('mcpTab.add', "Add server"), 'primary', { icon: Codicon.add });
		this._addButton.onclick = () => this._openAdd('form');
		append(root,
			$('div.aas-page-header', undefined,
				$('div.aas-page-heading', undefined,
					$('h2.aas-page-title', undefined, localize('mcpTab.title', "MCP Servers")),
					$('p.aas-page-subtitle', undefined, localize('mcpTab.subtitle', "Give Any Agent the tools of other programs and services. Keys and passwords are kept in the secure storage of this computer."))),
				this._addButton),
			this._addArea,
			this._notice,
			this._list,
			this._allowed);
		// CI-312: the other way round, AnyAgent for other AI apps (only the desktop app can do it)
		if (isNative) {
			this._register(this._instantiation.createInstance(OtherAiAppsSection)).render(root);
		}
		this._drawAllowed();
		this._register(this._mcpTools.onDidChangeAllowed(() => this._drawAllowed()));

		this._updates.value = autorun(reader => this._drawList(this._mcp.servers.read(reader)));
		// Connects only to servers the user already approved, and never asks anything.
		this._mcp.startEnabled().catch(() => { /* every server shows its own state */ });
	}

	// ---- The list -----------------------------------------------------------------------------------------------

	private _redraw(): void {
		this._drawList(this._mcp.servers.get());
	}

	/** The tools the user chose "Always allow this tool" for, with a way to take it back. */
	private _drawAllowed(): void {
		const allowed = this._mcpTools.allowed();
		if (!allowed.length) {
			this._allowed.replaceChildren();
			return;
		}
		this._allowed.replaceChildren(
			$('div.mcp-allowed-title', undefined, localize('mcpTab.allowedTitle', "Tools that run without asking you")),
			...allowed.map(entry => {
				const again = accButton(localize('mcpTab.askAgain', "Ask me again"), 'secondary', { small: true });
				again.onclick = () => this._mcpTools.forget(entry.choice);
				return $('div.mcp-allowed-row', { 'data-tool': entry.tool }, $('span.mcp-tool-name', undefined, entry.tool), $('span.mcp-tool-text', { title: entry.server }, entry.server), again);
			}));
	}

	private _drawList(servers: readonly IAnyAgentMcpServerInfo[]): void {
		if (!servers.length) {
			this._rows.clear();
			this._list.replaceChildren($('div.aas-card.aas-card-empty', undefined, localize('mcpTab.empty', "No MCP servers yet. Click \"Add server\" to type one in, paste a command, or import the ones of Claude or Codex.")));
			return;
		}
		const active = this._list.ownerDocument.activeElement;
		const focusedAction = isHTMLElement(active) && this._list.contains(active) ? active.dataset.focus : undefined;

		const elements = servers.map(server => {
			const shown = JSON.stringify([server, this._expanded.has(server.id), this._waiting.get(server.id)]);
			const row = this._rows.get(server.id);
			if (row?.shown === shown) {
				return row.element;
			}
			const created = this._createRow(server);
			this._rows.set(server.id, { ...created, shown });
			return created.element;
		});
		for (const id of [...this._rows.keys()]) {
			if (!servers.some(s => s.id === id)) {
				this._rows.delete(id);
			}
		}
		if (elements.length !== this._list.childElementCount || elements.some((e, i) => this._list.children[i] !== e)) {
			this._list.replaceChildren(...elements);
			if (focusedAction) {
				[...this._rows.values()].flatMap(r => r.buttons).find(b => b.dataset.focus === focusedAction)?.focus({ preventScroll: true });
			}
		}
	}

	private _createRow(server: IAnyAgentMcpServerInfo): Omit<IRow, 'shown'> {
		const isExpanded = this._expanded.has(server.id);
		const waiting = this._waiting.get(server.id);
		const label = isExpanded ? localize('mcpTab.hide', "Hide details") : server.tools.length ? toolCount(server.tools.length) : localize('mcpTab.details', "Details");
		const details = accButton(label, 'secondary', { small: true, icon: isExpanded ? Codicon.chevronDown : Codicon.chevronRight, className: 'mcp-details-btn', attrs: { 'aria-expanded': String(isExpanded), 'data-focus': `${server.id} details` } });
		details.onclick = () => {
			if (isExpanded) { this._expanded.delete(server.id); } else { this._expanded.add(server.id); }
			this._redraw();
		};

		const status = waiting ?? (server.problem ? `${server.problem}${server.originalError ? ` ${this._original(server.originalError)}` : ''}`
			: server.account ? describeAccount(server.account) : '');
		const actions = this._actions(server);
		const target = $('div.mcp-row-target', { title: server.target }, server.target);
		const row = $('div.mcp-row', { 'data-server': server.name, 'data-state': server.state },
			$('div.mcp-row-head', undefined,
				$('span.mcp-row-name', { title: server.name }, server.name),
				accPill(stateLabel(server.state), pillVariant(server.state)),
				...(server.scope === 'user' ? [] : [accPill(server.scope === 'project' ? localize('mcpTab.thisFolder', "This folder") : server.source)]),
				$('span.acc-spacer'),
				details,
				...actions),
			target,
			// Always there, so a change of the state never moves the rows below.
			$('div.mcp-row-status', { title: status, 'data-problem': String(!!server.problem && !waiting) }, status));
		if (isExpanded) {
			append(row, this._createDetails(server));
		}
		return { element: row, buttons: [details, ...actions] };
	}

	private _original(raw: string): string {
		return localize('mcpTab.original', "Original error: {0}", raw);
	}

	private _createDetails(server: IAnyAgentMcpServerInfo): HTMLElement {
		const box = $('div.mcp-details');
		if (server.problem && server.originalError) {
			const raw = server.originalError;
			const copy = accIconButton(Codicon.copy, localize('mcpTab.copyError', "Copy the error"));
			copy.onclick = () => this._clipboard.writeText(raw);
			append(box, $('div.mcp-details-error', undefined,
				$('div.mcp-details-error-text', undefined, $('div', undefined, server.problem), $('div.mcp-raw', undefined, this._original(raw))), copy));
			if (server.isRegistrationFailed && server.scope === 'user') {
				const enter = accButton(localize('mcpTab.enterClientId', "Enter a client ID"), 'secondary', { small: true, attrs: { 'data-focus': `${server.id} clientId` } });
				enter.onclick = () => this._run(server, this._mcp.enterClientId(server.id));
				append(box, $('div.mcp-client-id', undefined, $('span', undefined, localize('mcpTab.clientIdHint', "If the provider of this server gave you a client ID, you can use it instead.")), enter));
			}
		}
		const facts: [string, string][] = [
			[server.transport === 'http' ? localize('mcpTab.address', "Web address") : localize('mcpTab.command', "Local command"), server.target],
			[localize('mcpTab.savedIn', "Saved in"), server.source],
		];
		if (server.headerNames.length) {
			facts.push([localize('mcpTab.headers', "Headers"), server.headerNames.join(', ')]);
		}
		if (server.envNames.length) {
			facts.push([localize('mcpTab.env', "Environment variables"), server.envNames.join(', ')]);
		}
		append(box, $('div.mcp-facts', undefined, ...facts.flatMap(([name, value]) => [$('span.mcp-fact-name', undefined, name), $('span.mcp-fact-value', undefined, value)])));
		append(box, server.tools.length
			? $('div.mcp-tools', undefined, ...server.tools.map(tool => $('div.mcp-tool', undefined,
				$('span.mcp-tool-name', undefined, tool.name), $('span.mcp-tool-text', { title: tool.description }, tool.description))))
			: $('div.mcp-tools-empty', undefined, server.state === AnyAgentMcpState.Connected
				? localize('mcpTab.noTools', "This server has no tools.")
				: localize('mcpTab.toolsLater', "The tools are shown after the server is connected.")));
		return box;
	}

	private _actions(server: IAnyAgentMcpServerInfo): HTMLElement[] {
		const button = (label: string, action: string, run: () => void, kind: 'primary' | 'secondary' | 'danger' = 'secondary') => {
			const element = accButton(label, kind === 'primary' ? 'primary' : 'secondary', { small: true, className: kind === 'danger' ? 'aas-btn-danger' : undefined, attrs: { 'data-focus': `${server.id} ${action}`, 'aria-label': `${label}: ${server.name}` } });
			element.onclick = run;
			return element;
		};
		const run = (action: Promise<IAnyAgentMcpResult>, waiting?: string) => this._run(server, action, waiting);
		const start = (label: string) => button(label, 'main', () => run(this._mcp.start(server.id)), 'primary');
		const turnOff = button(localize('mcpTab.turnOff', "Turn off"), 'switch', () => run(this._mcp.disable(server.id)));
		const buttons: HTMLElement[] = [];
		switch (server.state) {
			case AnyAgentMcpState.Connected:
				if (server.account) {
					buttons.push(button(localize('mcpTab.signOut', "Sign out"), 'main', () => run(this._mcp.signOut(server.id))));
				}
				buttons.push(turnOff);
				break;
			case AnyAgentMcpState.Starting:
				buttons.push(button(localize('mcpTab.cancel', "Cancel"), 'main', () => run(this._mcp.stop(server.id))));
				break;
			case AnyAgentMcpState.NeedsSignIn:
				buttons.push(button(localize('mcpTab.signIn', "Sign in"), 'main', () => run(this._mcp.signIn(server.id), localize('mcpTab.finishSignIn', "Finish signing in in your browser. This page updates by itself.")), 'primary'), turnOff);
				break;
			case AnyAgentMcpState.NeedsTrust: buttons.push(start(localize('mcpTab.allow', "Allow and start")), turnOff); break;
			case AnyAgentMcpState.NeedsValue: buttons.push(start(localize('mcpTab.enterKey', "Enter it")), turnOff); break;
			case AnyAgentMcpState.Failed: buttons.push(start(localize('mcpTab.tryAgain', "Try again")), turnOff); break;
			case AnyAgentMcpState.NotStarted: buttons.push(start(localize('mcpTab.start', "Start")), turnOff); break;
			case AnyAgentMcpState.Off: buttons.push(button(localize('mcpTab.turnOn', "Turn on"), 'switch', () => run(this._mcp.enable(server.id)))); break;
		}
		if (server.scope !== 'other') {
			buttons.push(button(localize('mcpTab.remove', "Remove"), 'remove', () => this._remove(server), 'danger'));
		}
		return buttons;
	}

	private async _run(server: IAnyAgentMcpServerInfo, action: Promise<IAnyAgentMcpResult>, waiting?: string): Promise<void> {
		this._showNotice(undefined);
		if (waiting) {
			this._waiting.set(server.id, waiting);
			this._redraw();
		}
		try {
			const result = await action;
			// A problem of the connection is already in the row of the server.
			const now = this._mcp.get(server.id);
			if (result.ok || !now?.problem) {
				this._showNotice(result);
			}
		} finally {
			this._waiting.delete(server.id);
			this._redraw();
		}
	}

	private async _remove(server: IAnyAgentMcpServerInfo): Promise<void> {
		const { confirmed } = await this._dialogs.confirm({
			message: localize('mcpTab.removeAsk', "Remove the MCP server \"{0}\"?", server.name),
			detail: server.scope === 'project'
				? localize('mcpTab.removeProject', "It is removed from {0}, for everyone who opens this folder.", server.source)
				: localize('mcpTab.removeUser', "Its saved keys and its sign-in are deleted from this computer."),
			primaryButton: localize('mcpTab.remove', "Remove"),
		});
		if (confirmed) {
			await this._run(server, this._mcp.remove(server.id));
		}
	}

	private _showNotice(result: IAnyAgentMcpResult | undefined): void {
		const text = result ? `${result.message}${result.originalError ? ` ${this._original(result.originalError)}` : ''}` : '';
		this._notice.textContent = text;
		this._notice.title = text;
		this._notice.dataset.ok = String(result?.ok ?? true);
	}

	// ---- Add ----------------------------------------------------------------------------------------------------

	private _openAdd(mode: AddMode | undefined): void {
		this._addMode = mode;
		this._addButton!.disabled = !!mode;
		this._showNotice(undefined);
		if (!mode) {
			this._addArea.replaceChildren();
			this._addButton!.focus();
			return;
		}
		const pill = (id: AddMode, label: string) => {
			const element = accFilterPill(label, id === mode, { 'data-mode': id });
			element.onclick = () => this._openAdd(id);
			return element;
		};
		const card = $('div.aas-card.mcp-add-card', undefined, $('div.mcp-modes', undefined,
			pill('form', localize('mcpTab.modeForm', "Fill in a form")),
			pill('paste', localize('mcpTab.modePaste', "Paste JSON or a command")),
			pill('import', localize('mcpTab.modeImport', "Import from Claude or Codex"))));
		this._addArea.replaceChildren(card);
		switch (mode) {
			case 'form': this._drawForm(card); break;
			case 'paste': this._drawPaste(card); break;
			case 'import': this._drawImport(card); break;
		}
	}

	/** The last lines of every way to add: a place for a message that is always there, and the buttons. */
	private _drawFooter(card: HTMLElement, label: string, getServers: () => { servers: readonly IMcpServerSpec[]; scope: AnyAgentMcpScope } | string): { submit: HTMLButtonElement; message: HTMLElement } {
		const message = $('div.mcp-form-message', { role: 'status' });
		const submit = accButton(label, 'primary', { className: 'mcp-submit' });
		const cancel = accButton(localize('mcpTab.cancel', "Cancel"), 'secondary');
		cancel.onclick = () => this._openAdd(undefined);
		const say = (text: string, isProblem: boolean) => {
			message.textContent = text;
			message.dataset.problem = String(isProblem);
		};
		submit.onclick = async () => {
			const read = getServers();
			if (typeof read === 'string') {
				say(read, true);
				return;
			}
			submit.disabled = true;
			say(localize('mcpTab.adding', "Adding and connecting..."), false);
			const result = await this._mcp.add(read.servers, read.scope);
			submit.disabled = false;
			if (!card.isConnected) {
				return;
			}
			if (result.ok) {
				this._openAdd(undefined);
				// What is still missing is in the row of the server: not twice.
				const isAllDone = read.servers.every(s => this._mcp.get(s.name, read.scope)?.state === AnyAgentMcpState.Connected);
				this._showNotice(isAllDone ? result : { ok: true, message: localize('mcpTab.addedNames', "Added {0}. The list shows what is still to do.", read.servers.map(s => `"${s.name}"`).join(', ')) });
			} else {
				say(result.message, true);
			}
		};
		card.oninput = () => {
			if (message.dataset.problem === 'true') { // the user is correcting it
				say('', false);
			}
		};
		append(card, message, $('div.mcp-form-buttons', undefined, submit, cancel));
		return { submit, message };
	}

	private _drawForm(card: HTMLElement): void {
		const input = (label: string, placeholder: string, type = 'text') => $<HTMLInputElement>('input.acc-input', { type, placeholder, spellcheck: 'false', autocomplete: 'off', 'aria-label': label });
		const select = (label: string, options: readonly [string, string][]) => $<HTMLSelectElement>('select', { 'aria-label': label }, ...options.map(([value, text]) => $('option', { value }, text)));

		const name = input(localize('mcpTab.name', "Name"), localize('mcpTab.namePlaceholder', "my-server"));
		const kind = select(localize('mcpTab.kind', "Type"), [['http', localize('mcpTab.kindUrl', "Web address")], ['stdio', localize('mcpTab.kindCommand', "Local command")]]);
		const scope = select(localize('mcpTab.scope', "Save for"), [['user', localize('mcpTab.scopeUser', "Only me")], ['project', localize('mcpTab.scopeProject', "Everyone who opens this folder")]]);
		const target = input('', '');
		const targetField = accField('', target);
		const pairsField = accField('');
		const pairs: { name: HTMLInputElement; value: HTMLInputElement }[] = [];

		const addPair = () => {
			const isUrl = kind.value === 'http';
			const pair = {
				name: input(isUrl ? localize('mcpTab.headerName', "Header name") : localize('mcpTab.envName', "Variable name"), isUrl ? 'Authorization' : 'API_KEY'),
				value: input(localize('mcpTab.value', "Value"), isUrl ? localize('mcpTab.headerValue', "Bearer and your key") : localize('mcpTab.envValue', "Value"), 'password'),
			};
			pairs.push(pair);
			pairsField.insertBefore($('div.mcp-pair', undefined, pair.name, pair.value), more);
		};
		const more = accButton('', 'secondary', { small: true, icon: Codicon.add, className: 'mcp-more-btn' });
		more.onclick = () => { addPair(); pairs[pairs.length - 1].name.focus(); };

		const setLabel = (field: HTMLElement, text: string) => { field.firstElementChild!.textContent = text; };
		const drawKind = () => {
			const isUrl = kind.value === 'http';
			setLabel(targetField, isUrl ? localize('mcpTab.address', "Web address") : localize('mcpTab.command', "Local command"));
			target.setAttribute('aria-label', isUrl ? localize('mcpTab.address', "Web address") : localize('mcpTab.command', "Local command"));
			target.placeholder = isUrl ? 'https://example.com/mcp' : 'npx -y some-mcp-server';
			setLabel(pairsField, isUrl ? localize('mcpTab.headersOptional', "Headers, only if the service gave you a key") : localize('mcpTab.envOptional', "Environment variables, only if the server needs them"));
			more.lastElementChild!.textContent = isUrl ? localize('mcpTab.addHeader', "Add header") : localize('mcpTab.addVariable', "Add variable");
			pairs.length = 0;
			pairsField.replaceChildren(pairsField.firstElementChild!, more);
			addPair();
		};
		kind.onchange = drawKind;
		drawKind();

		append(card,
			$('div.mcp-form-grid', undefined, accField(localize('mcpTab.name', "Name"), name), accField(localize('mcpTab.kind', "Type"), accSelectWrap(kind)), accField(localize('mcpTab.scope', "Save for"), accSelectWrap(scope))),
			targetField, pairsField);
		this._drawFooter(card, localize('mcpTab.add', "Add server"), () => {
			const serverName = name.value.trim();
			if (!/^[A-Za-z0-9][\w.-]*$/.test(serverName)) {
				return localize('mcpTab.badName', "Give the server a name with letters, numbers, - and _ only.");
			}
			const used = pairs.filter(p => p.name.value.trim() || p.value.value);
			if (used.some(p => !p.name.value.trim() || !p.value.value)) {
				return localize('mcpTab.halfPair', "Fill in both the name and the value, or leave both empty.");
			}
			const values = Object.fromEntries(used.map(p => [p.name.value.trim(), p.value.value.trim()]));
			let entry: Record<string, unknown>;
			if (kind.value === 'http') {
				if (!target.value.trim()) {
					return localize('mcpTab.noAddress', "Type the web address of the server.");
				}
				entry = { type: 'http', url: target.value.trim(), headers: values };
			} else {
				const words = splitCommandLine(target.value.trim());
				if (!Array.isArray(words)) {
					return words.message;
				}
				if (!words.length) {
					return localize('mcpTab.noCommand', "Type the command that starts the server.");
				}
				entry = { type: 'stdio', command: words[0], args: words.slice(1), env: values };
			}
			const spec = readServerEntry(serverName, entry);
			return typeof spec === 'string' ? spec : { servers: [spec], scope: scope.value === 'project' ? 'project' : 'user' };
		});
		name.focus();
	}

	private _drawPaste(card: HTMLElement): void {
		const label = localize('mcpTab.pasteLabel', "A \"claude mcp add\" or \"codex mcp add\" command, or JSON");
		const text = $<HTMLTextAreaElement>('textarea.mcp-paste', { rows: '7', spellcheck: 'false', 'aria-label': label, placeholder: 'claude mcp add --transport http my-server https://example.com/mcp' });
		append(card, accField(label, text));
		const { message } = this._drawFooter(card, localize('mcpTab.add', "Add server"), () => {
			const command = parsePasted(text.value);
			return command.kind === 'add' ? command : command.kind === 'error' ? command.message : '';
		});
		text.oninput = () => {
			const command = text.value.trim() ? parsePasted(text.value) : undefined;
			message.dataset.problem = 'false';
			message.textContent = command?.kind === 'add' ? localize('mcpTab.found', "Found: {0}", command.servers.map(s => `${s.name} (${this._safeTarget(s)})`).join(', ')) : '';
		};
		text.focus();
	}

	/** The target of a server that is not saved yet, so its keys are still in it. */
	private _safeTarget(spec: IMcpServerSpec): string {
		return describeTarget(takeOutSecrets(spec).spec);
	}

	private async _drawImport(card: HTMLElement): Promise<void> {
		const box = append(card, $('div.mcp-import', undefined, $('div.mcp-import-empty', undefined, localize('mcpTab.looking', "Looking for servers on this computer..."))));
		const chosen = new Map<HTMLInputElement, IMcpServerSpec>();
		const { submit } = this._drawFooter(card, localize('mcpTab.addSelected', "Add selected"), () => {
			const servers = [...chosen].filter(([check]) => check.checked).map(([, spec]) => spec);
			return servers.length ? { servers, scope: 'user' } : localize('mcpTab.selectFirst', "Select at least one server first.");
		});
		submit.disabled = true;

		const sources = (await this._mcp.findImports()).filter(s => s.items.length || s.problems.length);
		if (!card.isConnected || this._addMode !== 'import') {
			return;
		}
		if (!sources.length) {
			box.replaceChildren($('div.mcp-import-empty', undefined, localize('mcpTab.importNone', "No MCP servers of Claude Desktop, Claude Code or Codex were found on this computer.")));
			return;
		}
		box.replaceChildren(...sources.map(source => this._createImportSource(source, chosen)));
		submit.disabled = !chosen.size;
	}

	private _createImportSource(source: IMcpImportSource, chosen: Map<HTMLInputElement, IMcpServerSpec>): HTMLElement {
		return $('div.mcp-import-source', { 'data-source': source.id },
			$('div.mcp-import-title', undefined, source.label, $('span.mcp-import-path', { title: source.path }, source.path)),
			...source.items.map(({ spec, detail }) => {
				const isAdded = this._mcp.get(spec.name, 'user') !== undefined;
				const check = $<HTMLInputElement>('input', { type: 'checkbox', 'aria-label': spec.name });
				check.disabled = isAdded;
				if (!isAdded) {
					chosen.set(check, spec);
				}
				const target = this._safeTarget(spec);
				return $('label.mcp-import-item', { 'data-disabled': String(isAdded) }, check, $('span.mcp-import-name', undefined, spec.name),
					$('span.mcp-import-target', { title: target }, target),
					$('span.mcp-import-note', undefined, isAdded ? localize('mcpTab.already', "Already added") : detail ?? ''));
			}),
			...source.problems.map(problem => $('div.mcp-import-problem', undefined, problem)));
	}
}

function pillVariant(state: AnyAgentMcpState): AccPillVariant {
	switch (state) {
		case AnyAgentMcpState.Connected: return 'success';
		case AnyAgentMcpState.Failed: return 'error';
		case AnyAgentMcpState.NeedsSignIn:
		case AnyAgentMcpState.NeedsTrust:
		case AnyAgentMcpState.NeedsValue: return 'warning';
		default: return 'neutral';
	}
}
