/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import './media/accountSettings.css';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { $, addDisposableListener, append, isHTMLElement, isHTMLInputElement, isHTMLTextAreaElement } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { SIGNED_IN_DATA_NOTE } from '../../../../platform/anyagentInstallation/common/installation.js';
import { isMacintosh, isNative } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { accountStorageKey, currentAccountFolderPart } from '../../customModules/common/anyagentAccountData.js';
import { ANYAGENT_GLOBAL_DATA_PATH_KEY, ANYAGENT_GLOBAL_ENTITY_COMPONENT_PATH_KEY, ANYAGENT_GLOBAL_ENTITY_TYPE_PATH_KEY, AnyAgentGlobalSubfolder, DEFAULT_ANYAGENT_GLOBAL_DATA_PATH, expandHomePath, getFolderNotAccessibleMessage, isFolderPermissionError, resolveAnyAgentGlobalPaths, validateGlobalPathInput } from '../../customModules/common/anyagentGlobalPaths.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { AccountSignInModal } from './accountSignInModal.js';
import { ALIYUN_MODEL_STUDIO_REGIONS, ALIYUN_PROVIDER_ID, IAgentCredential, IAgentCredentialService, IAgentModelReference, ISpeechModelReference, isNonChatModelId, isOpenAICompatibleProvider } from '../../agentsManager/common/agentsManager.js';
import { speechModelGroups } from '../../agentsManager/common/ttsProviderOptions.js';
import { isOwnServerKey, OWN_SERVER_COST_TEXT, OWN_SERVER_DEFAULT_OFF, OWN_SERVER_DEFAULT_ON, OWN_SERVER_HELP, OWN_SERVER_LABEL, ownServerDefault } from '../../agentsManager/common/ownServer.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { TICKET_SUMMARY_AUTO_HELP, TICKET_SUMMARY_AUTO_LABEL, TICKET_SUMMARY_AUTO_STORAGE_KEY } from '../../workspacesExplorer/common/ticketSummary.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IVoiceModel, IVoiceModelService, VOICE_PROVIDER_CATALOG, VoiceModelProvider } from '../../voiceModels/common/voiceModel.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { RequestChannelClient } from '../../../../platform/request/common/requestIpc.js';
import { CredentialsSettingsTab } from './credentialsSettingsTab.js';
import { McpSettingsTab } from './mcpSettingsTab.js';
import { RulesSettingsTab } from './rulesSettingsTab.js';
import { WebBrowserSettingsTab } from './webBrowserSettingsTab.js';
import { renderAgentPermissionsSettings } from './agentPermissionsSettings.js';
import { ICodingToolsService } from '../../aiAgent/browser/codingToolsService.js';
import { IAgentPermissionsService } from '../../aiAgent/browser/agentPermissionsService.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { formatContextLength, formatPerMillion, getModelPriceCatalog, IModelPriceCatalog, lookupModelPrice } from '../../agentsManager/browser/modelPricing.js';
import { defaultModelIdOf, inputPriceReader, isAutoModelOn, setAutoModelOn } from '../../aiAgent/browser/agentModelRouting.js';
import { AUTO_MODEL_HELP, AUTO_MODEL_LABEL, FAST_MODEL_HELP, FAST_MODEL_LABEL, routingNoOpReason, STRONG_MODEL_HELP, STRONG_MODEL_LABEL, TIER_DEFAULT_RULES, tierModelsOf } from '../../aiAgent/common/modelRouting.js';
import { createModelPickerField } from '../../customModules/browser/modelPickerField.js';
import { orderProviderCards, PROVIDER_CARD_DISABLED_SUFFIX, PROVIDER_CARD_PICKER_LABEL, PROVIDER_CARD_SELECTED_STORAGE_KEY, restoredScrollTop, selectedProviderCard, selectionAfterDelete } from '../common/providerCardOrder.js';
import { accButton, accField, accIconButton, accPill, accSelectWrap } from '../../customModules/browser/componentCardStyles.js';

export type AccountPanelTab = 'Account' | 'General' | 'Permissions' | 'Rules' | 'Credentials' | 'McpServers' | 'WebBrowser' | 'Appearance' | 'Models' | 'VoiceModels' | 'Customizations';

/** The overlay of the most recently opened account dialog, per document (shared across instances so only one is shown). */
const activeAccountModalOverlays = new WeakMap<Document, HTMLElement>();

interface INavItem { readonly id: AccountPanelTab; readonly label: string; readonly icon: ThemeIcon }

/** UI-89: the Settings menu (groups, order, codicons) and the breadcrumb name of each page. */
const NAV_GROUPS: readonly { readonly section: string; readonly items: readonly INavItem[] }[] = [
	{
		section: 'User & System',
		items: [
			{ id: 'Account', label: 'Account Profile', icon: Codicon.account },
			{ id: 'General', label: 'General', icon: Codicon.settings },
			{ id: 'Permissions', label: 'Workspace Permissions', icon: Codicon.shield },
			{ id: 'Rules', label: 'Rules', icon: Codicon.checklist },
			{ id: 'Credentials', label: 'Credentials', icon: Codicon.key }
		]
	},
	{
		section: 'Environment',
		items: [
			{ id: 'Appearance', label: 'Appearance & Theme', icon: Codicon.deviceDesktop },
			{ id: 'Models', label: 'AI LLM Providers', icon: Codicon.chip },
			{ id: 'VoiceModels', label: 'Voice & Audio Models', icon: Codicon.mic },
			{ id: 'McpServers', label: 'MCP Servers', icon: Codicon.plug },
			// CI-355: only where the AI can work in Chrome
			...(isMacintosh && isNative ? [{ id: 'WebBrowser', label: 'Web Browser', icon: Codicon.globe } as const] : []),
			{ id: 'Customizations', label: 'Agent Customizations', icon: Codicon.commentDiscussion }
		]
	}
];

const TAB_CRUMBS: Record<AccountPanelTab, string> = {
	Account: 'Account',
	General: 'General',
	Permissions: 'Permissions',
	Rules: 'Rules',
	Credentials: 'Credentials',
	McpServers: 'MCP Servers',
	WebBrowser: 'Web Browser',
	Appearance: 'Appearance',
	Models: 'Models',
	VoiceModels: 'Voice Models',
	Customizations: 'Customizations'
};

const MASKED_KEY = '•'.repeat(20);

type SettingsPillVariant = 'neutral' | 'success' | 'info' | 'danger' | 'tag';

/** A status pill of the shared acc- layer, plus the Settings-only variants (info, danger, uppercase tag). */
function settingsPill(text: string, variant: SettingsPillVariant = 'neutral', icon?: ThemeIcon): HTMLElement {
	const pill = accPill(text, variant === 'success' ? 'success' : 'neutral', icon);
	if (variant === 'info' || variant === 'danger' || variant === 'tag') {
		pill.classList.add(`aas-pill-${variant}`);
	}
	return pill;
}

/** A text button of the shared acc- layer; 'danger' is the red-tinted outlined variant (Sign Out, Delete). */
function settingsButton(label: string, kind: 'primary' | 'secondary' | 'danger', options: { icon?: ThemeIcon; small?: boolean; title?: string } = {}): HTMLButtonElement {
	const btn = accButton(label, kind === 'primary' ? 'primary' : 'secondary', { icon: options.icon, small: options.small, className: kind === 'danger' ? 'aas-btn-danger' : undefined });
	if (options.title) {
		btn.title = options.title;
	}
	return btn;
}

/** Changes the label of a button made by `settingsButton` (keeps its icon). */
function setButtonLabel(btn: HTMLButtonElement, label: string): void {
	const labelEl = btn.lastElementChild;
	if (labelEl) {
		labelEl.textContent = label;
	} else {
		btn.textContent = label;
	}
}

/** Page title + subtitle (+ optional right-aligned actions). */
function pageHeader(parent: HTMLElement, title: string, subtitle: string, ...aside: HTMLElement[]): HTMLElement {
	const header = append(parent, $('div.aas-page-header'));
	append(header, $('div.aas-page-heading', undefined, $('h2.aas-page-title', undefined, title), $('p.aas-page-subtitle', undefined, subtitle)));
	for (const a of aside) {
		append(header, a);
	}
	return header;
}

/** A section: title with a divider under it (+ optional right-aligned actions); returns the section element. */
function section(parent: HTMLElement, title: string, ...aside: HTMLElement[]): HTMLElement {
	const sec = append(parent, $('section.aas-section'));
	const header = append(sec, $('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, title)));
	if (aside.length) {
		append(header, $('div.aas-section-aside', undefined, ...aside));
	}
	return sec;
}

/** A text input drawn like the shared fields. */
function textInput(placeholder = '', value = ''): HTMLInputElement {
	const input = $<HTMLInputElement>('input.acc-input', { type: 'text', spellcheck: 'false' });
	input.placeholder = placeholder;
	input.value = value;
	return input;
}

function option(value: string, text: string, selected = false): HTMLOptionElement {
	const opt = $<HTMLOptionElement>('option');
	opt.value = value;
	opt.textContent = text;
	opt.selected = selected;
	return opt;
}

/** "Account: Name (a•••••@gmail.com)": an e-mail address keeps its first letter and its domain. */
function maskEmails(label: string): string {
	return label.replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (_m, first: string, domain: string) => `${first}${'•'.repeat(5)}@${domain}`);
}

/** Shows a success / error message box (icon + text); returns the text so it can be copied. */
function showResult(box: HTMLElement, textEl: HTMLElement, iconEl: HTMLElement, success: boolean, text: string): string {
	box.style.display = '';
	box.classList.toggle('aas-result-success', success);
	box.classList.toggle('aas-result-error', !success);
	iconEl.className = ThemeIcon.asClassName(success ? Codicon.pass : Codicon.error);
	textEl.textContent = text;
	return text;
}

/** UI-189: where the page was before a redraw: scroll position and the focused control (to find it again after). */
interface ISettingsView {
	readonly scrollTop: number;
	/** Inner scroll areas (an expanded price table): their class, which one of that class in the card / page, and the scrollTop. */
	readonly inner: readonly { readonly cardId: string | undefined; readonly cls: string; readonly index: number; readonly top: number }[];
	readonly focus?: {
		/** The control itself: some controls (the Configure New API Credential form) are moved into the new page. */
		readonly el: HTMLElement;
		readonly cardId: string | undefined;
		readonly tag: string;
		readonly label: string | null;
		readonly cls: string;
		readonly index: number;
		/** Top of the card the control is in (else of the control), relative to the scroll content: kept on screen. */
		readonly top: number;
		readonly selection?: { readonly start: number | null; readonly end: number | null };
	};
}

/** Every element under `root` (in document order) that matches `test`. */
function descendantsOf(root: HTMLElement, test: (el: HTMLElement) => boolean): HTMLElement[] {
	const out: HTMLElement[] = [];
	const walk = (el: Element) => {
		for (const child of Array.from(el.children)) {
			if (isHTMLElement(child)) {
				if (test(child)) {
					out.push(child);
				}
				walk(child);
			}
		}
	};
	walk(root);
	return out;
}

/** The card a control is in (data-credential-id), else the page. */
function viewScopeOf(el: HTMLElement, container: HTMLElement): { scope: HTMLElement; cardId: string | undefined } {
	for (let n: HTMLElement | null = el; n && n !== container; n = n.parentElement) {
		const id = n.getAttribute('data-credential-id');
		if (id) {
			return { scope: n, cardId: id };
		}
	}
	return { scope: container, cardId: undefined };
}

function contentTopOf(el: HTMLElement, container: HTMLElement): number {
	return el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
}

/** The card (data-credential-id) shown in the page, if any. */
function cardInView(container: HTMLElement, cardId: string): HTMLElement | undefined {
	return descendantsOf(container, e => e.getAttribute('data-credential-id') === cardId)[0];
}

function captureView(container: HTMLElement): ISettingsView {
	const inner = descendantsOf(container, e => e.scrollTop > 0).map(el => {
		const { scope, cardId } = viewScopeOf(el, container);
		return { cardId, cls: el.className, index: descendantsOf(scope, e => e.className === el.className).indexOf(el), top: el.scrollTop };
	});
	const active = container.ownerDocument.activeElement;
	if (!isHTMLElement(active) || !container.contains(active) || active === container) {
		return { scrollTop: container.scrollTop, inner };
	}
	const { scope, cardId } = viewScopeOf(active, container);
	const anchor = cardId ? scope : active;
	const index = descendantsOf(scope, e => e.tagName === active.tagName).indexOf(active);
	const isText = (isHTMLInputElement(active) && /^(text|password|search|url|email|number)$/.test(active.type)) || isHTMLTextAreaElement(active);
	return {
		scrollTop: container.scrollTop,
		inner,
		focus: {
			el: active, cardId, tag: active.tagName, label: active.getAttribute('aria-label'), cls: active.className, index, top: contentTopOf(anchor, container),
			selection: isText ? { start: (active as HTMLInputElement).selectionStart, end: (active as HTMLInputElement).selectionEnd } : undefined
		}
	};
}

/** Puts the scroll position and the focus back after a redraw (the focused control stays where it was on screen). */
function restoreView(container: HTMLElement, view: ISettingsView): void {
	const max = () => container.scrollHeight - container.clientHeight;
	container.scrollTop = restoredScrollTop(view.scrollTop, undefined, undefined, max());
	for (const s of view.inner) {
		const scope = s.cardId ? cardInView(container, s.cardId) : container;
		const el = scope ? descendantsOf(scope, e => e.className === s.cls)[s.index] : undefined;
		if (el) {
			el.scrollTop = s.top;
		}
	}
	const f = view.focus;
	if (!f) {
		return;
	}
	let target: HTMLElement | undefined = container.contains(f.el) ? f.el : undefined;
	let scope: HTMLElement = container;
	if (f.cardId) {
		const card = cardInView(container, f.cardId);
		if (!card) {
			return; // another card is shown now (deleted, or another one picked)
		}
		scope = card;
		container.scrollTop = restoredScrollTop(view.scrollTop, f.top, contentTopOf(card, container), max());
	}
	if (!target) {
		// the same control in the new page: same label, else (fields only) the same position
		const same = descendantsOf(scope, e => e.tagName === f.tag);
		target = (f.label !== null ? same.find(e => e.getAttribute('aria-label') === f.label && e.className === f.cls) : undefined)
			?? (f.tag !== 'BUTTON' && same[f.index]?.className === f.cls ? same[f.index] : undefined);
	}
	if (!target) {
		return;
	}
	if (!f.cardId) {
		container.scrollTop = restoredScrollTop(view.scrollTop, f.top, contentTopOf(target, container), max());
	}
	target.focus({ preventScroll: true });
	if (f.selection && (isHTMLInputElement(target) || isHTMLTextAreaElement(target))) {
		try {
			target.setSelectionRange(f.selection.start, f.selection.end);
		} catch {
			// not a text control
		}
	}
}

export class AccountManagementDialog extends Disposable {
	private container: HTMLElement | undefined;
	private activeTab: AccountPanelTab = 'Account';
	private renderNavFn?: () => void;
	private tabTitleSpan: HTMLElement | undefined;

	constructor(
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@ICommandService private readonly commandService: ICommandService,
		@INotificationService private readonly notificationService: INotificationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IAgentCredentialService private readonly agentCredentialService: IAgentCredentialService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IStorageService private readonly _storageService: IStorageService,
		@IVoiceModelService private readonly voiceModelService: IVoiceModelService,
		@IDialogService private readonly dialogService: IDialogService,
		@IMainProcessService private readonly mainProcessService: IMainProcessService,
		@IFileService private readonly fileService: IFileService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IPathService private readonly pathService: IPathService,
		@ILayoutService private readonly layoutService: ILayoutService
	) {
		super();
	}

	/** The Credentials tab (CI-34); cleared whenever a tab is rendered again or the dialog closes. */
	private readonly _credentialsDisposables = this._register(new DisposableStore());

	/** Listeners of the Agent Customizations tab; cleared whenever the tab is rendered again or the dialog closes. */
	private readonly _customizationsDisposables = this._register(new DisposableStore());

	/** UI-189: the newest redraw (an older one that finishes later is dropped). */
	private _renderGeneration = 0;
	/** UI-189: the provider order shown since the page was opened (kept while it stays open). */
	private _providerOrder: string[] | undefined;
	/** UI-189: the "Configure New API Credential" form, kept across redraws so text typed into it is not lost. */
	private _addCredentialForm: HTMLElement | undefined;
	/** UI-189: per key, the price table's "Show all" and sort, and the open "How the defaults are chosen", kept across redraws. */
	private readonly _tableView = new Map<string, { expanded: boolean; sortKey: 'name' | 'input' | 'output'; sortAsc: boolean }>();
	private readonly _openTierRules = new Set<string>();

	private _requestService: IRequestService | undefined;
	private _priceCatalog: IModelPriceCatalog | undefined;

	/** Estimated prices (third-party catalogs). Waits at most a few seconds so the tab never hangs offline. */
	private async loadPriceCatalog(forceRefresh = false): Promise<IModelPriceCatalog | undefined> {
		this._requestService ??= new RequestChannelClient(this.mainProcessService.getChannel('request'));
		const timeout = new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), forceRefresh ? 30000 : 8000));
		const catalog = await Promise.race([getModelPriceCatalog(this._requestService, this._storageService, forceRefresh), timeout]);
		this._priceCatalog = catalog ?? this._priceCatalog;
		return this._priceCatalog;
	}

	public close(): void {
		if (this.container) {
			this.container.remove();
			this.container = undefined;
		}
		this.renderNavFn = undefined;
		this._customizationsDisposables.clear();
		this._credentialsDisposables.clear();
	}

	public async show(initialTab: AccountPanelTab = 'Account'): Promise<void> {
		this.activeTab = initialTab;
		await this.createModal();
	}

	private async switchTab(tab: AccountPanelTab, contentArea: HTMLElement, targetDocument: Document): Promise<void> {
		this.activeTab = tab;
		if (this.tabTitleSpan) {
			this.tabTitleSpan.textContent = TAB_CRUMBS[tab];
		}
		this.renderNavFn?.();
		await this.renderContent(contentArea, targetDocument, true);
	}

	private async createModal(): Promise<void> {
		// UI-89: inside the workbench element, so the theme color tokens (--vscode-*) apply to the panel
		const host = this.layoutService.activeContainer;
		const targetDocument = host.ownerDocument;

		// Remove any existing modal
		const existing = activeAccountModalOverlays.get(targetDocument);
		if (existing && existing.isConnected) {
			existing.remove();
		}

		const overlay = $('div.anyagent-account-modal-overlay.aas-overlay');
		const dialog = append(overlay, $('div.anyagent-account-dialog.aas-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' }));

		// Header: "Settings > Page" + close
		const header = append(dialog, $('div.aas-header'));
		const crumb = append(header, $('div.aas-breadcrumb'));
		append(crumb, renderIcon(Codicon.settingsGear));
		append(crumb, $('span.aas-crumb-root', undefined, 'Settings'));
		append(crumb, $(`span.aas-crumb-sep${ThemeIcon.asCSSSelector(Codicon.chevronRight)}`, { 'aria-hidden': 'true' }));
		this.tabTitleSpan = append(crumb, $('span#anyagent-panel-tab-title.aas-crumb-current', undefined, TAB_CRUMBS[this.activeTab]));
		const closeBtn = append(header, accIconButton(Codicon.close, 'Close Settings', undefined, 'aas-close'));
		closeBtn.onclick = () => this.close();

		// Body: nav (left) + content (right)
		const mainBody = append(dialog, $('div.aas-body'));
		const sidebar = append(mainBody, $('nav.aas-nav', { 'aria-label': 'Settings sections' }));
		const contentArea = append(mainBody, $('div.aas-content'));

		const renderNav = () => {
			sidebar.textContent = '';
			for (const group of NAV_GROUPS) {
				append(sidebar, $('div.aas-nav-group-title', undefined, group.section));
				for (const item of group.items) {
					const btn = append(sidebar, $<HTMLButtonElement>('button.aas-nav-item', { type: 'button', 'data-tab': item.id, title: item.label }));
					if (this.activeTab === item.id) {
						btn.setAttribute('aria-current', 'page');
					}
					append(btn, renderIcon(item.icon));
					append(btn, $('span.aas-nav-label', undefined, item.label));
					btn.onclick = () => this.switchTab(item.id, contentArea, targetDocument);
				}
			}
		};

		this.renderNavFn = renderNav;
		renderNav();

		host.appendChild(overlay);
		this.container = overlay;
		activeAccountModalOverlays.set(targetDocument, overlay);

		// Asynchronously populate content safely
		try {
			await this.renderContent(contentArea, targetDocument, true);
		} catch (err) {
			console.error('Failed to populate Account Panel content:', err);
		}
	}

	/**
	 * Draws the current page. `opened`: the page was just opened (tab switch / dialog open): starts at the top and works
	 * out the provider order again. Otherwise (UI-189: a change on the page redraws it) the new page is built off screen
	 * and swapped in, the scroll position is kept (the card being edited stays where it was on screen) and the focus and
	 * caret go back to the same control.
	 */
	private async renderContent(container: HTMLElement, targetDocument: Document, opened = false): Promise<void> {
		const generation = ++this._renderGeneration;
		if (opened) {
			this._providerOrder = undefined;
			this._addCredentialForm = undefined;
			this._tableView.clear();
			this._openTierRules.clear();
		}
		const view = opened ? undefined : captureView(container);
		this._credentialsDisposables.clear();
		const page = $('div.aas-page', { 'data-page': this.activeTab });

		if (this.activeTab === 'Account') {
			await this.renderAccountTab(page, container, targetDocument);
		} else if (this.activeTab === 'Permissions') {
			await this.renderPermissionsTab(page, container, targetDocument);
		} else if (this.activeTab === 'Credentials') {
			// CI-34: Settings → Credentials
			container.textContent = '';
			append(container, page);
			const tab = this._credentialsDisposables.add(this.instantiationService.createInstance(CredentialsSettingsTab));
			await tab.render(page, targetDocument);
		} else if (this.activeTab === 'Rules') {
			await this._credentialsDisposables.add(this.instantiationService.createInstance(RulesSettingsTab)).render(page);
		} else if (this.activeTab === 'WebBrowser') {
			await this._credentialsDisposables.add(this.instantiationService.createInstance(WebBrowserSettingsTab)).render(page);
		} else if (this.activeTab === 'McpServers') {
			this._credentialsDisposables.add(this.instantiationService.createInstance(McpSettingsTab)).render(page);
		} else if (this.activeTab === 'Models') {
			await this.renderModelsTab(page, container, targetDocument);
		} else if (this.activeTab === 'VoiceModels') {
			await this.renderVoiceModelsTab(page, container, targetDocument);
		} else if (this.activeTab === 'Customizations') {
			this.renderCustomizationsTab(page);
		} else {
			this.renderGenericTab(page, this.activeTab);
		}
		if (generation !== this._renderGeneration) {
			return; // a newer redraw started meanwhile
		}
		if (page.parentElement !== container) {
			container.textContent = '';
			append(container, page);
		}
		if (view) {
			restoreView(container, view);
		} else {
			container.scrollTop = 0;
		}
	}

	// ------------------------------------------------------------------ Account Profile

	private async renderAccountTab(page: HTMLElement, container: HTMLElement, targetDocument: Document): Promise<void> {
		pageHeader(page, 'Account Profile', 'Manage your Any Agent accounts, single sign-on preferences, and subscription details.');

		// Active Plan
		const planCard = append(page, $('div.aas-card.aas-plan-card'));
		const planRow = append(planCard, $('div.aas-row'));
		append(planRow, $('div.aas-row-main', undefined, $('div.aas-label', undefined, 'Active Plan'), $('div.aas-name', undefined, 'Any Agent AI Pro Plan')));
		const planBtn = append(planRow, $('div.aas-row-actions')).appendChild(settingsButton('Upgrade Plan', 'primary'));
		planBtn.onclick = () => {
			this.notificationService.status('Any Agent Pro Plan is active.', { hideAfter: 3000 });
		};

		// Identity Providers
		const sec = section(page, 'Connected Identity Providers');
		const list = append(sec, $('div.aas-list.aas-identity-list'));

		let isGoogleConnected = false;
		let googleAccount = '';
		try {
			const sessions = await this.authenticationService.getSessions('google');
			if (sessions && sessions.length > 0) {
				isGoogleConnected = true;
				googleAccount = sessions[0].account.label;
			}
		} catch (e) {
			// ignore
		}

		append(list, this.createProviderRow(
			'Google',
			`Google Cloud & Any Agent AI OAuth Authentication. ${SIGNED_IN_DATA_NOTE}`,
			isGoogleConnected,
			googleAccount,
			isGoogleConnected ? 'Sign Out' : 'Sign in with Google',
			async () => {
				if (isGoogleConnected) {
					this.close();
					const signInModal = this.instantiationService.createInstance(AccountSignInModal);
					signInModal.show(true);
					await this.commandService.executeCommand('anyagent.google.logout');
				} else {
					await this.commandService.executeCommand('anyagent.google.login');
				}
				if (container.isConnected) {
					await this.renderContent(container, targetDocument);
				}
			}
		));
		append(list, this.createProviderRow('GitHub', 'GitHub repository synchronization & OAuth access.', false, undefined, 'Connect GitHub', async () => {
			this.notificationService.info('GitHub Authentication configuration is ready in resources/auth.');
		}));
		append(list, this.createProviderRow('Microsoft', 'Microsoft Azure AD & Enterprise SSO login.', false, undefined, 'Connect Microsoft', async () => {
			this.notificationService.info('Microsoft Authentication configuration is ready in resources/auth.');
		}));
		append(list, this.createProviderRow('Apple', 'Apple Account SSO integration.', false, undefined, 'Connect Apple', async () => {
			this.notificationService.info('Apple Authentication configuration is ready in resources/auth.');
		}));
	}

	private createProviderRow(providerName: string, desc: string, isConnected: boolean, accountLabel: string | undefined, actionText: string, onAction: () => void): HTMLElement {
		const row = $('div.aas-row.aas-identity-row', { 'data-provider': providerName });
		const main = append(row, $('div.aas-row-main'));
		append(main, $('div.aas-title-line', undefined,
			$('span.aas-name', undefined, providerName),
			settingsPill(isConnected ? 'Connected' : 'Not connected', isConnected ? 'success' : 'neutral')
		));
		append(main, $('div.aas-desc', undefined, isConnected && accountLabel ? `Account: ${maskEmails(accountLabel)}` : desc));
		const actionBtn = append(row, $('div.aas-row-actions')).appendChild(settingsButton(actionText, isConnected ? 'danger' : 'secondary'));
		actionBtn.onclick = onAction;
		return row;
	}

	// ------------------------------------------------------------------ Workspace Permissions

	private async renderPermissionsTab(page: HTMLElement, container: HTMLElement, targetDocument: Document): Promise<void> {
		pageHeader(page, 'Workspace Permissions', 'What the AI (Agent Central and AI Agent cards) may do on this computer: commands, project grants and protected locations.');
		// CI-216 (ANYAG-0927): command kinds, Agent Central's "Allow all", project grants, protected locations, identity check
		await renderAgentPermissionsSettings(page, {
			permissions: this.instantiationService.invokeFunction(a => a.get(IAgentPermissionsService)),
			configuration: this.instantiationService.invokeFunction(a => a.get(IConfigurationService)),
			fileDialog: this.fileDialogService,
			notifications: this.notificationService,
			// CI-217: the workspaces a protected location can be allowed in
			workspaces: async () => {
				try {
					const list = await this.instantiationService.invokeFunction(a => a.get(IWorkspacesExplorerService)).getWorkspaces();
					return [...new Set(list.map(w => (w.code ?? '').replace(/-0000$/i, '').trim().toUpperCase()).filter(Boolean))];
				} catch {
					return [];
				}
			},
			centralFolders: () => this.instantiationService.invokeFunction(a => a.get(ICodingToolsService)).centralFolders(),
			redraw: () => { void this.renderContent(container, targetDocument); }
		});
	}

	// ------------------------------------------------------------------ AI LLM Providers

	/** "Default Model" picker: the model used wherever a model can be chosen but was not. */
	private async renderDefaultModelCard(page: HTMLElement, container: HTMLElement, targetDocument: Document): Promise<void> {
		const credentials = (await this.agentCredentialService.getCredentials()).filter(c => c.isEnabled !== false);
		const current = this.agentCredentialService.getDefaultModel();

		const card = append(page, $('div.aas-card.aas-default-model-card'));
		const row = append(card, $('div.aas-row'));
		const textCol = append(row, $('div.aas-row-main'));
		append(textCol, $('div.aas-name.aas-name-sm', undefined, 'Default Model'));
		const desc = append(textCol, $('div.aas-desc', undefined, 'Pre-selected in Agent Central chat, new agents and prompt fields, or used when no model is chosen. Voice models are configured separately.'));

		const select = $<HTMLSelectElement>('select.aas-default-model-select', { 'aria-label': 'Default Model' });
		select.appendChild(option('', 'Not set (each feature uses its own fallback)'));

		let hasAny = false;
		for (const cred of credentials) {
			const models = (cred.cachedModels || []).filter(m => !isNonChatModelId(m)).sort((a, b) => a.localeCompare(b));
			if (models.length === 0) {
				continue;
			}
			hasAny = true;
			const group = $<HTMLOptGroupElement>('optgroup');
			group.label = `${cred.name} (${cred.providerId})`;
			for (const m of models) {
				const price = lookupModelPrice(this._priceCatalog, m);
				const selected = !!current && current.modelId === m && (current.credentialId ? current.credentialId === cred.id : current.providerId === cred.providerId);
				group.appendChild(option(
					JSON.stringify({ providerId: cred.providerId, modelId: m, credentialId: cred.id }),
					price ? `${m}  ·  ~${formatPerMillion(price.input)} in / ${formatPerMillion(price.output)} out` : m,
					selected
				));
			}
			select.appendChild(group);
		}
		if (!hasAny) {
			desc.textContent += ' Add a provider below and click Refresh to load its models first.';
		}

		select.onchange = async () => {
			const ref = select.value ? JSON.parse(select.value) as IAgentModelReference : undefined;
			this.agentCredentialService.setDefaultModel(ref);
			this.notificationService.status(ref ? `Default model set to ${ref.modelId}.` : 'Default model cleared.', { hideAfter: 3000 });
			await this.renderContent(container, targetDocument);
		};
		append(row, $('div.aas-control', undefined, accSelectWrap(select)));
	}

	/** CI-298: "Speech Model" picker, kept apart from the Default Model. */
	private async renderSpeechModelCard(page: HTMLElement, container: HTMLElement, targetDocument: Document): Promise<void> {
		const current = this.agentCredentialService.getSpeechModel();
		const groups = speechModelGroups(await this.agentCredentialService.getCredentials(), current);
		const row = append(append(page, $('div.aas-card.aas-speech-model-card')), $('div.aas-row'));
		const textCol = append(row, $('div.aas-row-main'));
		append(textCol, $('div.aas-name.aas-name-sm', undefined, 'Speech Model'));
		append(textCol, $('div.aas-desc', undefined, 'Reads text aloud: the listening questions of a Quiz, and every Text to Speech card without a model of its own. The list shows all models of your accounts: pick one that can speak.'));
		if (current?.voice) {
			append(textCol, $('div.aas-desc', undefined, `Voice: ${current.voice}`));
		}
		if (!groups.length) {
			append(textCol, $('div.aas-desc', undefined, 'Add a provider below and click Refresh to load its models first.'));
		}
		const select = $<HTMLSelectElement>('select.aas-speech-model-select', { 'aria-label': 'Speech Model' });
		select.appendChild(option('', 'Not set (nothing is read aloud)'));
		for (const g of groups) {
			const group = $<HTMLOptGroupElement>('optgroup');
			group.label = g.label;
			for (const m of g.models) {
				group.appendChild(option(JSON.stringify(m.ref), m.label, m.selected));
			}
			select.appendChild(group);
		}
		select.onchange = async () => {
			const ref = select.value ? JSON.parse(select.value) as ISpeechModelReference : undefined;
			this.agentCredentialService.setDefaultSpeechModel(ref);
			this.notificationService.status(ref ? `Speech model set to ${ref.modelId}.` : 'Speech model cleared.', { hideAfter: 3000 });
			await this.renderContent(container, targetDocument);
		};
		append(row, $('div.aas-control', undefined, accSelectWrap(select)));
	}

	/** CI-193: the app-wide switch "Choose the model automatically by task" (default on). */
	private renderAutoModelCard(page: HTMLElement, container: HTMLElement, targetDocument: Document): void {
		const card = append(page, $('div.aas-card.aas-auto-model-card'));
		const row = append(card, $('div.aas-row'));
		append(row, $('div.aas-row-main', undefined,
			$('div.aas-name.aas-name-sm', undefined, AUTO_MODEL_LABEL),
			$('div.aas-desc', undefined, `${AUTO_MODEL_HELP} Used by Agent Central, ticket summaries and Quick Notes; each AI Agent card has its own switch.`),
			$('div.aas-desc', undefined, `${FAST_MODEL_HELP} ${STRONG_MODEL_HELP} Both are set per key below.`)
		));
		const on = isAutoModelOn(this._storageService);
		const label = append(append(row, $('div.aas-row-actions')), $(`label.aas-check${on ? '.aas-check-on' : ''}`));
		const box = append(label, $<HTMLInputElement>('input.aas-auto-model', { type: 'checkbox', 'aria-label': AUTO_MODEL_LABEL }));
		box.checked = on;
		// UI-258: always the same word, so that a tick means on
		append(label, $('span', undefined, 'On'));
		box.onchange = async () => {
			setAutoModelOn(this._storageService, box.checked);
			this.notificationService.status(box.checked ? 'The model is chosen automatically by task.' : 'Every task uses the one selected model.', { hideAfter: 3000 });
			await this.renderContent(container, targetDocument);
		};
	}

	/**
	 * CI-193: "Fast model" and "Strong model" of one key: a model picker each (every chat model of the key), the default
	 * by rule when the user did not choose, "Use default" to go back to it, and the rules of the defaults.
	 */
	private renderTierModels(credCard: HTMLElement, cred: IAgentCredential, container: HTMLElement, targetDocument: Document): void {
		const models = (cred.cachedModels || []).filter(m => !isNonChatModelId(m));
		if (models.length === 0) {
			return;
		}
		const tiers = tierModelsOf(cred, defaultModelIdOf(cred, this.agentCredentialService.getDefaultModel()));
		append(credCard, $('div.aas-divider'));
		append(credCard, $('div.aas-caption', undefined, 'Models by Task'));
		const box = append(credCard, $('div.aas-list.aas-tier-models', { 'data-credential-tiers': cred.name }));
		const tierRow = (tier: 'fast' | 'strong', label: string, help: string, value: string | undefined, isDefault: boolean, byRule: string | undefined) => {
			const row = append(box, $('div.aas-row.aas-tier-row', { 'data-tier': tier, 'data-model': value ?? '', 'data-default': String(isDefault) }));
			append(row, $('div.aas-row-main', undefined,
				$('div.aas-name.aas-name-sm', undefined, label),
				$('div.aas-desc', undefined, help),
				$('div.aas-desc.aas-tier-default', undefined, isDefault ? (value ? `Chosen by the rules below: ${value}.` : 'The rules below found no cheaper model in this key.') : `Chosen by you. The rules below would choose: ${byRule ?? 'none'}.`)
			));
			const control = append(row, $('div.aas-control.aas-tier-control', { style: 'display: flex; align-items: center; gap: 8px; min-width: 240px;' }));
			const save = async (model: string | undefined) => {
				await this.agentCredentialService.updateCredential({ ...cred, [tier === 'fast' ? 'fastModel' : 'strongModel']: model });
				this.notificationService.status(model ? `${label} of '${cred.name}' set to ${model}.` : `${label} of '${cred.name}' is chosen by the rules again.`, { hideAfter: 3000 });
				await this.renderContent(container, targetDocument);
			};
			const picker = createModelPickerField(control, { className: `aas-tier-picker-${tier}`, ariaLabel: `${label} of ${cred.name}`, onPick: model => { void save(model); } });
			picker.update({ models, value, placeholder: 'No cheaper model', disabled: false });
			if (!isDefault) {
				const reset = append(control, settingsButton('Use default', 'secondary', { small: true }));
				reset.classList.add('aas-tier-reset');
				reset.title = `Let the rules choose the ${label} again`;
				reset.onclick = () => { void save(undefined); };
			}
		};
		tierRow('fast', FAST_MODEL_LABEL, FAST_MODEL_HELP, tiers.fast, tiers.fastIsDefault, tiers.defaults.fast);
		tierRow('strong', STRONG_MODEL_LABEL, `${STRONG_MODEL_HELP} A model picked on a card or in Agent Central is used for this work instead.`, tiers.strong, tiers.strongIsDefault, tiers.defaults.strong);
		const noOp = routingNoOpReason({ auto: isAutoModelOn(this._storageService), selectedModel: tiers.strong ?? '', tiers, models, priceOf: inputPriceReader(this._storageService) });
		if (noOp) {
			append(box, $('div.aas-desc.aas-tier-noop', { role: 'note', style: 'padding: 8px 16px 0;' }, noOp));
		}
		const rules = append(box, $<HTMLDetailsElement>('details.aas-tier-rules', { style: 'padding: 8px 16px 10px;' }));
		rules.open = this._openTierRules.has(cred.id);
		rules.ontoggle = () => { if (rules.open) { this._openTierRules.add(cred.id); } else { this._openTierRules.delete(cred.id); } };
		append(rules, $('summary.aas-desc', { style: 'cursor: pointer;' }, 'How the defaults are chosen'));
		for (const line of TIER_DEFAULT_RULES) {
			append(rules, $('div.aas-desc', undefined, line));
		}
	}

	/**
	 * CI-212: "Runs on my own server (no per-token cost)" of one key: shows the value in use (the user's choice, else the
	 * default by the endpoint address) and why; ticking or unticking saves the user's choice; "Use default" goes back.
	 */
	private renderOwnServerRow(credCard: HTMLElement, cred: IAgentCredential, container: HTMLElement, targetDocument: Document): void {
		const on = isOwnServerKey(cred);
		const userSet = typeof cred.ownServer === 'boolean';
		const byDefault = ownServerDefault(cred);
		append(credCard, $('div.aas-divider'));
		const row = append(credCard, $('div.aas-row.aas-own-server-row', { 'data-own-server': String(on), 'data-own-server-set': String(userSet) }));
		append(row, $('div.aas-row-main', undefined,
			$('div.aas-name.aas-name-sm', undefined, OWN_SERVER_LABEL),
			$('div.aas-desc', undefined, OWN_SERVER_HELP),
			$('div.aas-desc.aas-own-server-why', undefined, userSet ? `Set by you. By its address it would be ${byDefault ? 'ticked' : 'not ticked'}.` : (byDefault ? OWN_SERVER_DEFAULT_ON : OWN_SERVER_DEFAULT_OFF))
		));
		const actions = append(row, $('div.aas-row-actions'));
		const label = append(actions, $(`label.aas-check${on ? '.aas-check-on' : ''}`));
		const box = append(label, $<HTMLInputElement>('input.aas-own-server', { type: 'checkbox', 'aria-label': `${OWN_SERVER_LABEL}: ${cred.name}` }));
		box.checked = on;
		// UI-258: always the same word, so that a tick means on
		append(label, $('span', undefined, 'On'));
		const save = async (value: boolean | undefined) => {
			// the key as saved now (models may have been fetched since this page was drawn)
			const fresh = (await this.agentCredentialService.getCredential(cred.id)) ?? cred;
			const next: IAgentCredential = { ...fresh, ownServer: value };
			if (value === undefined) {
				delete (next as { ownServer?: boolean }).ownServer;
			}
			await this.agentCredentialService.updateCredential(next);
			const nowOn = isOwnServerKey(next);
			this.notificationService.status(nowOn ? `'${cred.name}' runs on your own server: no step or token limit with it.` : `'${cred.name}' is paid per token: the usual limits apply.`, { hideAfter: 3000 });
			await this.renderContent(container, targetDocument);
		};
		box.onchange = () => { void save(box.checked); };
		if (userSet) {
			const reset = append(actions, settingsButton('Use default', 'secondary', { small: true }));
			reset.classList.add('aas-own-server-reset');
			reset.title = 'Let the endpoint address decide again';
			reset.onclick = () => { void save(undefined); };
		}
	}

	/** UI-189: "Title" of one key: the name shown in the picker and the prompt nodes' provider dropdown. Saved on Enter or on leaving the box. */
	private renderTitleRow(credCard: HTMLElement, cred: IAgentCredential, container: HTMLElement, targetDocument: Document): void {
		append(credCard, $('div.aas-divider'));
		const row = append(credCard, $('div.aas-row.aas-provider-title-row'));
		append(row, $('div.aas-row-main', undefined,
			$('div.aas-name.aas-name-sm', undefined, 'Title'),
			$('div.aas-desc', undefined, 'Your own name for this key. It is shown in the Provider card list above and in the provider dropdown of prompt nodes. Press Enter or leave the box to save.')
		));
		const input = textInput('Title of this key', cred.name);
		input.classList.add('aas-provider-title');
		input.setAttribute('aria-label', 'Title of this key');
		append(row, $('div.aas-control', undefined, input));
		let saving = false;
		const save = async () => {
			const name = input.value.trim();
			if (saving || !name || name === cred.name) {
				if (!name) {
					input.value = cred.name;
				}
				return;
			}
			saving = true;
			const fresh = (await this.agentCredentialService.getCredential(cred.id)) ?? cred;
			await this.agentCredentialService.updateCredential({ ...fresh, name });
			this.notificationService.status(`Renamed '${cred.name}' to '${name}'.`, { hideAfter: 3000 });
			await this.renderContent(container, targetDocument);
		};
		input.onchange = () => { void save(); };
		input.onkeydown = e => {
			if (e.key === 'Enter') {
				e.preventDefault();
				void save();
			} else if (e.key === 'Escape') {
				input.value = cred.name;
			}
		};
	}

	/** CI-163: "Make ticket summaries automatically" (uses the Default Model; on by default). */
	private renderTicketSummaryCard(page: HTMLElement): void {
		const card = append(page, $('div.aas-card.aas-ticket-summary-card'));
		const row = append(card, $('div.aas-row'));
		append(row, $('div.aas-row-main', undefined,
			$('div.aas-name.aas-name-sm', undefined, TICKET_SUMMARY_AUTO_LABEL),
			$('div.aas-desc', undefined, TICKET_SUMMARY_AUTO_HELP)
		));
		const on = this._storageService.getBoolean(TICKET_SUMMARY_AUTO_STORAGE_KEY, StorageScope.APPLICATION, true);
		const label = append(append(row, $('div.aas-row-actions')), $(`label.aas-check${on ? '.aas-check-on' : ''}`));
		const box = append(label, $<HTMLInputElement>('input.aas-ticket-summary-auto', { type: 'checkbox', 'aria-label': TICKET_SUMMARY_AUTO_LABEL }));
		box.checked = on;
		// UI-258: always the same word, so that a tick means on
		append(label, $('span', undefined, 'On'));
		box.onchange = () => {
			this._storageService.store(TICKET_SUMMARY_AUTO_STORAGE_KEY, box.checked, StorageScope.APPLICATION, StorageTarget.USER);
			label.classList.toggle('aas-check-on', box.checked);
			this.notificationService.status(box.checked ? 'Ticket summaries are made automatically.' : 'Ticket summaries are made only when you ask.', { hideAfter: 3000 });
		};
	}

	/** Makes clear that prices are estimates, with the catalog age and a manual refresh. */
	private renderPriceDisclaimer(page: HTMLElement, container: HTMLElement, targetDocument: Document): void {
		const card = append(page, $('div.aas-card.aas-price-card'));
		const row = append(card, $('div.aas-row'));
		append(row, $('div.aas-row-lead.aas-row-lead-plain', undefined, renderIcon(Codicon.info)));
		const updated = this._priceCatalog ? new Date(this._priceCatalog.fetchedAt).toLocaleString() : 'not available (offline?)';
		append(row, $('div.aas-row-main', undefined,
			$('div.aas-name.aas-name-sm', undefined, 'Prices are estimates only'),
			$('div.aas-desc', undefined, 'Public catalogs (OpenRouter, LiteLLM) provide unofficial USD estimates per 1M tokens. Actual prices may vary by region, context length, discounts, or recent changes. Check provider pricing. "~" denotes a base-model price.'),
			$('div.aas-desc.aas-price-updated', undefined, `Last updated: ${updated}`)
		));
		const refreshBtn = append(row, $('div.aas-row-actions')).appendChild(settingsButton('Refresh prices', 'secondary'));
		refreshBtn.onclick = async () => {
			refreshBtn.disabled = true;
			setButtonLabel(refreshBtn, 'Refreshing...');
			await this.loadPriceCatalog(true);
			await this.renderContent(container, targetDocument);
		};
	}

	/** Model table of one credential: estimated prices, sortable, click "Set default" for chat models. */
	private renderCredentialModelsTable(host: HTMLElement, cred: { id: string; providerId: string }, models: readonly string[], container: HTMLElement, targetDocument: Document, ownServer = false): void {
		type SortKey = 'name' | 'input' | 'output';
		const kept = this._tableView.get(cred.id);
		let sortKey: SortKey = kept?.sortKey ?? 'input';
		let sortAsc = kept?.sortAsc ?? true;
		let isExpanded = kept?.expanded ?? false;
		const keep = () => this._tableView.set(cred.id, { expanded: isExpanded, sortKey, sortAsc });
		const collapsedLimit = 8;

		const rows = models.map(id => ({ id, price: lookupModelPrice(this._priceCatalog, id), chat: !isNonChatModelId(id) }));
		const defaultRef = this.agentCredentialService.getDefaultModel();
		const isDefault = (id: string) => !!defaultRef && defaultRef.modelId === id && (defaultRef.credentialId ? defaultRef.credentialId === cred.id : defaultRef.providerId === cred.providerId);

		const wrap = append(host, $('div.aas-section'));
		const render = () => {
			wrap.textContent = '';
			const sorted = [...rows].sort((a, b) => {
				// Default model first, then chat models, then by the chosen column (unknown prices last)
				const pin = Number(isDefault(b.id)) - Number(isDefault(a.id)) || Number(b.chat) - Number(a.chat);
				if (pin) {
					return pin;
				}
				if (sortKey === 'name') {
					return (sortAsc ? 1 : -1) * a.id.localeCompare(b.id);
				}
				const av = a.price?.[sortKey];
				const bv = b.price?.[sortKey];
				if (av === undefined || bv === undefined) {
					return av === undefined && bv === undefined ? a.id.localeCompare(b.id) : (av === undefined ? 1 : -1);
				}
				return (sortAsc ? 1 : -1) * (av - bv) || a.id.localeCompare(b.id);
			});
			const visible = isExpanded ? sorted : sorted.slice(0, collapsedLimit);

			const scroller = append(wrap, $(`div.aas-table-wrap${isExpanded ? '.aas-table-scroll' : ''}`));
			const table = append(scroller, $('table.aas-table.aas-model-table'));
			const headRow = append(append(table, $('thead')), $('tr'));
			const header = (label: string, key: SortKey | undefined, cls: string) => {
				const th = append(headRow, $(`th.${cls}`, { title: label }, label));
				if (key) {
					th.classList.add('aas-sortable');
					th.title = `${label}: click to sort`;
					if (key === sortKey) {
						th.setAttribute('aria-sort', sortAsc ? 'ascending' : 'descending');
						append(th, renderIcon(sortAsc ? Codicon.chevronUp : Codicon.chevronDown));
					}
					th.onclick = () => {
						sortAsc = key === sortKey ? !sortAsc : true;
						sortKey = key;
						keep();
						render();
					};
				}
			};
			header('Model', 'name', 'aas-col-model');
			header('Input / 1M (est.)', 'input', 'aas-col-price.aas-num');
			header('Output / 1M (est.)', 'output', 'aas-col-price.aas-num');
			header('Context', undefined, 'aas-col-ctx.aas-num');
			header('Action', undefined, 'aas-col-action');

			const tbody = append(table, $('tbody'));
			for (const row of visible) {
				const def = isDefault(row.id);
				const tr = append(tbody, $(`tr${def ? '.aas-row-default' : ''}${row.chat ? '' : '.aas-row-nonchat'}`, { 'data-model': row.id }));
				const approx = row.price && row.price.matchedId !== row.id.toLowerCase() ? '~' : '';
				const priceTitle = row.price ? `Estimated, from ${row.price.source} (${row.price.matchedId}). Not an official price.` : 'No public price estimate found.';
				append(tr, $('td.aas-col-model', { title: row.id }, row.id));
				if (ownServer) {
					// CI-212: a model on the user's own server has no per-token cost (no $ estimate)
					append(tr, $('td.aas-num.aas-muted.aas-own-server-cost', { colspan: '2', title: 'This key runs on your own server, so tokens cost nothing extra.' }, OWN_SERVER_COST_TEXT));
				} else {
					append(tr, $('td.aas-num', { title: priceTitle }, row.price ? approx + formatPerMillion(row.price.input) : '—'));
					append(tr, $('td.aas-num', { title: priceTitle }, row.price ? approx + formatPerMillion(row.price.output) : '—'));
				}
				append(tr, $('td.aas-num.aas-muted', undefined, formatContextLength(row.price?.contextLength)));
				const actionCell = append(tr, $('td.aas-col-action'));
				if (def) {
					append(actionCell, settingsPill('Default', 'info'));
				} else if (row.chat) {
					const btn = append(actionCell, settingsButton('Set default', 'secondary', { small: true }));
					btn.onclick = async () => {
						this.agentCredentialService.setDefaultModel({ providerId: cred.providerId, modelId: row.id, credentialId: cred.id });
						this.notificationService.status(`Default model set to ${row.id}.`, { hideAfter: 3000 });
						await this.renderContent(container, targetDocument);
					};
				} else {
					append(actionCell, $('span.aas-muted', undefined, 'non-chat'));
				}
			}

			if (rows.length > collapsedLimit) {
				const toggle = append(wrap, $<HTMLButtonElement>('button.aas-link-btn.aas-table-toggle', { type: 'button' }));
				append(toggle, $('span', undefined, isExpanded ? 'Collapse' : `Show all ${rows.length} models`));
				append(toggle, renderIcon(isExpanded ? Codicon.chevronUp : Codicon.chevronDown));
				toggle.onclick = e => {
					e.preventDefault();
					isExpanded = !isExpanded;
					keep();
					render();
				};
			}
		};
		render();
	}

	private async renderModelsTab(page: HTMLElement, container: HTMLElement, targetDocument: Document): Promise<void> {
		pageHeader(page, 'AI LLM Providers & Credentials', 'Configure and manage API keys, custom endpoints, and secure credentials for Any Agent models.');

		await this.loadPriceCatalog();
		await this.renderDefaultModelCard(page, container, targetDocument);
		await this.renderSpeechModelCard(page, container, targetDocument);
		this.renderAutoModelCard(page, container, targetDocument);
		this.renderTicketSummaryCard(page);
		this.renderPriceDisclaimer(page, container, targetDocument);

		// Voice & Audio Speech-to-Text: link to the Voice Models page
		const voiceCard = append(page, $('div.aas-card.aas-card-highlight.aas-voice-link-card'));
		const voiceRow = append(voiceCard, $('div.aas-row'));
		append(voiceRow, $('div.aas-row-lead.aas-row-lead-plain', undefined, renderIcon(Codicon.mic)));
		append(voiceRow, $('div.aas-row-main', undefined,
			$('div.aas-name.aas-name-sm', undefined, 'Voice & Audio Speech-to-Text Models'),
			$('div.aas-desc', undefined, 'Manage speech recognition and transcription for Agent Central voice input.')
		));
		const voiceBtn = append(append(voiceRow, $('div.aas-row-actions')), $<HTMLButtonElement>('button.aas-link-btn', { type: 'button' }));
		append(voiceBtn, $('span', undefined, 'Voice Models'));
		append(voiceBtn, renderIcon(Codicon.chevronRight));
		voiceBtn.onclick = () => this.switchTab('VoiceModels', container, targetDocument);

		// Saved credentials (secure OS keychain). UI-189: one card at a time, chosen in the "Provider card" picker.
		const credSec = section(page, 'Secure Custom Credentials (OS Keychain)');
		const credentials = orderProviderCards(await this.agentCredentialService.getCredentials(), this._providerOrder);
		this._providerOrder = credentials.map(c => c.id);

		if (credentials.length === 0) {
			append(credSec, $('div.aas-card.aas-card-empty', undefined, 'No custom API credentials configured yet. Save keys securely using keychain storage below.'));
		} else {
			const selectedId = selectedProviderCard(this._providerOrder, this._storageService.get(this.selectedCardKey(), StorageScope.APPLICATION));
			const pickerRow = append(credSec, $('div.aas-card.aas-provider-picker-card'));
			const row = append(pickerRow, $('div.aas-row'));
			append(row, $('div.aas-row-main', undefined,
				$('div.aas-name.aas-name-sm', undefined, PROVIDER_CARD_PICKER_LABEL),
				$('div.aas-desc', undefined, `Choose the key to show and edit. Enabled keys first; disabled ones last, marked "${PROVIDER_CARD_DISABLED_SUFFIX.trim()}". To add one, use Configure New API Credential below.`)
			));
			const select = $<HTMLSelectElement>('select.aas-provider-picker', { 'aria-label': PROVIDER_CARD_PICKER_LABEL });
			for (const cred of credentials) {
				select.appendChild(option(cred.id, cred.name + (cred.isEnabled === false ? PROVIDER_CARD_DISABLED_SUFFIX : ''), cred.id === selectedId));
			}
			select.onchange = async () => {
				this.storeSelectedCard(select.value);
				await this.renderContent(container, targetDocument);
			};
			append(row, $('div.aas-control', undefined, accSelectWrap(select)));
			const cred = credentials.find(c => c.id === selectedId);
			if (cred) {
				this.renderProviderCard(credSec, cred, container, targetDocument);
			}
		}

		this.renderAddCredentialForm(page, credentials, container, targetDocument);
	}

	private selectedCardKey(): string {
		return accountStorageKey(PROVIDER_CARD_SELECTED_STORAGE_KEY, this._storageService);
	}

	private storeSelectedCard(id: string | undefined): void {
		if (id) {
			this._storageService.store(this.selectedCardKey(), id, StorageScope.APPLICATION, StorageTarget.USER);
		} else {
			this._storageService.remove(this.selectedCardKey(), StorageScope.APPLICATION);
		}
	}

	/** One provider card: title, status, Enabled, Refresh, Delete, own server, models by task, the price table. */
	private renderProviderCard(credSec: HTMLElement, cred: IAgentCredential, container: HTMLElement, targetDocument: Document): void {
		const enabled = cred.isEnabled !== false;
		const credCard = append(credSec, $(`div.aas-card.aas-provider-card${enabled ? '' : '.aas-card-dim'}`, { 'data-credential': cred.name, 'data-credential-id': cred.id }));
		const topRow = append(credCard, $('div.aas-row'));
		const leftInfo = append(topRow, $('div.aas-row-main'));

		const status = cred.connectionStatus || 'unverified';
		const statusPill = !enabled ? settingsPill('Disabled', 'neutral')
			: status === 'connected' ? settingsPill('Connected', 'success')
				: status === 'error' ? settingsPill('Error', 'danger')
					: settingsPill('Unverified', 'neutral');
		append(leftInfo, $('div.aas-title-line', undefined, $('span.aas-name', undefined, cred.name), settingsPill(cred.providerId, 'info'), statusPill));

		append(leftInfo, $('div.aas-meta', undefined, renderIcon(Codicon.lock), $('span.aas-masked', undefined, MASKED_KEY), $('span', undefined, 'Stored securely')));
		if (cred.customUrl) {
			append(leftInfo, $('div.aas-meta', undefined, `Endpoint: ${cred.customUrl}`));
		}
		if (cred.lastVerifiedAt) {
			const verified = append(leftInfo, $('div.aas-meta', undefined, `Last verified: ${new Date(cred.lastVerifiedAt).toLocaleString()}`));
			if (status === 'error' && cred.connectionMessage) {
				verified.textContent += ` (${cred.connectionMessage})`;
				verified.classList.add('aas-text-danger');
			}
		}

		const actionsDiv = append(topRow, $('div.aas-row-actions'));
		const toggleContainer = append(actionsDiv, $(`label.aas-check${enabled ? '.aas-check-on' : ''}`));
		const toggleInput = append(toggleContainer, $<HTMLInputElement>('input', { type: 'checkbox', 'aria-label': `Enable ${cred.name}` }));
		toggleInput.checked = enabled;
		// UI-258: the word never changes: a tick is on, no tick is off ("Disabled" beside an empty box read as "tick it to disable")
		append(toggleContainer, $('span', undefined, 'Enabled'));
		toggleInput.onchange = async () => {
			const fresh = (await this.agentCredentialService.getCredential(cred.id)) ?? cred;
			await this.agentCredentialService.updateCredential({ ...fresh, isEnabled: toggleInput.checked });
			this.notificationService.status(`Credential '${cred.name}' is now ${toggleInput.checked ? 'Enabled' : 'Disabled'}.`, { hideAfter: 3000 });
			await this.renderContent(container, targetDocument);
		};

		const refreshBtn = append(actionsDiv, settingsButton('Refresh', 'secondary'));
		refreshBtn.onclick = async () => {
			setButtonLabel(refreshBtn, 'Refreshing...');
			refreshBtn.disabled = true;
			try {
				await this.agentCredentialService.refreshCredential(cred.id);
				this.notificationService.status(`Credential '${cred.name}' verified successfully!`, { hideAfter: 3000 });
			} catch (err) {
				this.notificationService.error(`Verification failed: ${err.message || err}`);
			}
			await this.renderContent(container, targetDocument);
		};

		const delBtn = append(actionsDiv, settingsButton('Delete', 'danger'));
		delBtn.onclick = async () => {
			if (confirm(`Are you sure you want to delete the API key '${cred.name}'?`)) {
				// UI-189: the picker then shows the next card in the list
				this.storeSelectedCard(selectionAfterDelete(this._providerOrder ?? [], cred.id));
				await this.agentCredentialService.removeCredential(cred.id);
				this.notificationService.status(`Credential '${cred.name}' deleted successfully.`, { hideAfter: 3000 });
				await this.renderContent(container, targetDocument);
			}
		};

		// UI-189: the title (the name in the picker), renamed in place
		this.renderTitleRow(credCard, cred, container, targetDocument);

		// CI-212: "Runs on my own server (no per-token cost)"
		this.renderOwnServerRow(credCard, cred, container, targetDocument);

		// CI-193: the Fast and the Strong model of this key
		this.renderTierModels(credCard, cred, container, targetDocument);

		append(credCard, $('div.aas-divider'));
		append(credCard, $('div.aas-caption', undefined, 'Available Models · Estimated Prices (USD)'));
		const cached = cred.cachedModels || [];
		if (cached.length === 0) {
			append(credCard, $('div.aas-desc', undefined, status === 'unverified' ? 'Not verified yet. Click Refresh to query models.' : 'No models retrieved from provider.'));
		} else {
			this.renderCredentialModelsTable(credCard, cred, cached, container, targetDocument, isOwnServerKey(cred));
		}
	}

	/** "Configure New API Credential": title, provider, endpoint, key, fetch models, test, save. */
	private renderAddCredentialForm(page: HTMLElement, credentials: readonly { providerId: string; cachedModels?: string[] }[], container: HTMLElement, targetDocument: Document): void {
		const addSec = section(page, 'Configure New API Credential');
		if (this._addCredentialForm) {
			// UI-189: a redraw keeps the form as it is (text typed into it, fetched models, the result box)
			append(addSec, this._addCredentialForm);
			return;
		}
		const formCard = this._addCredentialForm = append(addSec, $('div.aas-card.aas-form.aas-add-credential-form'));

		// Title
		const nameInput = textInput('e.g. Gemini Pro Production, Anthropic Team Key');
		append(formCard, accField('Credential Custom Title', nameInput, $('div.aas-hint', undefined, 'Your own label for this key, used to tell saved credentials apart. It is shown in the credential list and in the provider dropdown of prompt nodes. Optional.')));

		// Provider
		const provSelect = $<HTMLSelectElement>('select', { 'aria-label': 'Model Provider' });
		provSelect.append(
			option('gemini', 'Google Gemini'),
			option('openai', 'OpenAI'),
			option('anthropic', 'Anthropic Claude'),
			option('aliyun', 'Alibaba Cloud Model Studio (Qwen, DeepSeek, Kimi, GLM)'),
			option('custom-openai', 'Custom / Other Endpoint (OpenAI/Compatible)')
		);
		append(formCard, accField('Model Provider', accSelectWrap(provSelect)));

		// Endpoint (OpenAI-compatible providers)
		const endpointInput = textInput('e.g. https://api.deepseek.com/v1, http://localhost:11434/v1');
		const endpointHelp = $('div.aas-hint', undefined, 'For DeepSeek, use: https://api.deepseek.com/v1. For SiliconFlow, use: https://api.siliconflow.cn/v1. For local Ollama, use: http://localhost:11434/v1');
		const customEndpointGroup = append(formCard, accField('Custom Endpoint Base URL', endpointInput, endpointHelp));
		const endpointLabel = customEndpointGroup.firstElementChild as HTMLElement;
		customEndpointGroup.style.display = 'none';

		const customEndpointHelpText = endpointHelp.textContent;
		const aliyunRegionUrls = ALIYUN_MODEL_STUDIO_REGIONS.map(r => r.url);
		provSelect.onchange = () => {
			if (provSelect.value === ALIYUN_PROVIDER_ID) {
				// Same OpenAI-compatible form, pre-filled with the region endpoint (a key only works in its own region)
				customEndpointGroup.style.display = '';
				endpointLabel.textContent = 'Region Endpoint Base URL';
				if (!endpointInput.value.trim()) {
					endpointInput.value = ALIYUN_MODEL_STUDIO_REGIONS[0].url;
				}
				endpointHelp.textContent = 'Use the endpoint of the region where the API key was created. ' + ALIYUN_MODEL_STUDIO_REGIONS.map(r => `${r.label}: ${r.url}`).join(' · ');
			} else if (provSelect.value === 'custom-openai') {
				customEndpointGroup.style.display = '';
				endpointLabel.textContent = 'Custom Endpoint Base URL';
				if (aliyunRegionUrls.includes(endpointInput.value.trim())) {
					endpointInput.value = '';
				}
				endpointHelp.textContent = customEndpointHelpText;
			} else {
				customEndpointGroup.style.display = 'none';
			}
		};

		// API key (masked, with a show / hide eye)
		const keyInput = textInput('Paste key value here...');
		keyInput.type = 'password';
		keyInput.autocomplete = 'off';
		keyInput.setAttribute('aria-label', 'API Key');
		const revealBtn = accIconButton(Codicon.eye, 'Show key');
		revealBtn.onclick = () => {
			const hidden = keyInput.type === 'password';
			keyInput.type = hidden ? 'text' : 'password';
			revealBtn.textContent = '';
			append(revealBtn, renderIcon(hidden ? Codicon.eyeClosed : Codicon.eye));
			revealBtn.title = hidden ? 'Hide key' : 'Show key';
			revealBtn.setAttribute('aria-label', revealBtn.title);
		};
		append(formCard, accField('API Key / Token String', $('div.aas-input-reveal', undefined, keyInput, revealBtn)));
		let fetchedModelsList: string[] = [];

		// Default / test model + Fetch Models
		const testModelSelect = $<HTMLSelectElement>('select', { 'aria-label': 'Default / Test Model' });
		const updateTestModelDefaults = () => {
			testModelSelect.textContent = '';
			const prov = provSelect.value;
			const cachedList: string[] = [];
			for (const c of credentials.filter(c => c.providerId === prov && Array.isArray(c.cachedModels) && c.cachedModels.length > 0)) {
				for (const m of (c.cachedModels || [])) {
					if (!cachedList.includes(m)) {
						cachedList.push(m);
					}
				}
			}

			let opts: { value: string; label: string }[] = [];
			if (prov === 'gemini') {
				opts = [
					{ value: 'gemini-2.5-flash', label: 'gemini-2.5-flash (Default)' },
					{ value: 'gemini-2.5-pro', label: 'gemini-2.5-pro' },
					{ value: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite' }
				];
			} else if (prov === 'openai') {
				opts = [
					{ value: 'gpt-4o-mini', label: 'gpt-4o-mini (Default)' },
					{ value: 'gpt-4o', label: 'gpt-4o' },
					{ value: 'gpt-4-turbo', label: 'gpt-4-turbo' },
					{ value: 'gpt-3.5-turbo', label: 'gpt-3.5-turbo' }
				];
			} else if (prov === 'anthropic') {
				opts = [
					{ value: 'claude-3-5-sonnet-20241022', label: 'claude-3-5-sonnet-20241022 (Default)' },
					{ value: 'claude-3-5-haiku-20241022', label: 'claude-3-5-haiku-20241022' }
				];
			} else {
				opts = [
					{ value: 'default-model', label: 'default-model (Default)' }
				];
			}

			for (const m of cachedList) {
				if (!opts.some(o => o.value === m)) {
					opts.push({ value: m, label: m });
				}
			}
			for (const opt of opts) {
				testModelSelect.appendChild(option(opt.value, opt.label));
			}
		};
		updateTestModelDefaults();
		provSelect.addEventListener('change', updateTestModelDefaults);

		const fetchBtn = settingsButton('Fetch Models', 'secondary', { icon: Codicon.cloudDownload });
		append(formCard, accField('Default / Test Model', $('div.aas-input-row', undefined, accSelectWrap(testModelSelect), fetchBtn)));

		// Test / fetch result
		const resultBox = append(formCard, $('div.aas-result'));
		resultBox.style.display = 'none';
		const resultIcon = append(resultBox, renderIcon(Codicon.pass));
		const resultText = append(resultBox, $('span.aas-result-text'));
		// UI-178: the copy icon only (check icon for 2 s after the copy)
		const copyBtn = append(resultBox, copyIconButton('aas-result-copy', 'Copy the full result'));
		let textToCopy = '';
		copyBtn.onclick = () => {
			this.clipboardService.writeText(textToCopy).then(() => showCopied(copyBtn), err => {
				console.error('Failed to copy text:', err);
				showCopied(copyBtn, false);
			});
		};
		const show = (success: boolean, text: string) => { textToCopy = showResult(resultBox, resultText, resultIcon, success, text); };
		const hideResult = () => {
			resultBox.style.display = 'none';
			resultText.textContent = '';
		};

		// Button row
		const btnRow = append(formCard, $('div.aas-form-actions'));
		const testSpinner = append(btnRow, $('span.aas-status-text'));
		testSpinner.style.display = 'none';

		fetchBtn.onclick = async () => {
			hideResult();
			testSpinner.style.display = '';
			testSpinner.textContent = 'Fetching models list...';
			fetchBtn.disabled = true;

			try {
				const apiKeyVal = keyInput.value.trim();
				const providerVal = provSelect.value;
				let customUrlVal: string | undefined = undefined;

				if (isOpenAICompatibleProvider(providerVal)) {
					const endpointVal = endpointInput.value.trim();
					if (!endpointVal) {
						testSpinner.style.display = 'none';
						fetchBtn.disabled = false;
						show(false, 'Please enter a custom endpoint URL to fetch models.');
						return;
					}
					customUrlVal = endpointVal;
				}

				if (!apiKeyVal) {
					testSpinner.style.display = 'none';
					fetchBtn.disabled = false;
					show(false, 'Please enter an API Key to fetch models.');
					return;
				}

				const models = await this.agentCredentialService.fetchModels(providerVal, apiKeyVal, customUrlVal);
				testSpinner.style.display = 'none';
				fetchBtn.disabled = false;

				if (models && models.length > 0) {
					fetchedModelsList = models;
					testModelSelect.textContent = '';
					for (const m of models) {
						testModelSelect.appendChild(option(m, m));
					}
					show(true, `Model list retrieved successfully! Found ${models.length} models.`);
				} else {
					show(false, 'Failed to retrieve models: No models returned by the endpoint.');
				}
			} catch (err) {
				testSpinner.style.display = 'none';
				fetchBtn.disabled = false;
				show(false, `Error fetching models: ${err.message || err}`);
			}
		};

		const testBtn = append(btnRow, settingsButton('Test API', 'secondary'));
		testBtn.onclick = async () => {
			hideResult();
			testSpinner.style.display = '';
			testSpinner.textContent = 'Testing connection...';
			testBtn.disabled = true;

			try {
				const apiKeyVal = keyInput.value.trim();
				const providerVal = provSelect.value;
				const selectedModel = testModelSelect.value;
				let customUrlVal: string | undefined = undefined;

				if (isOpenAICompatibleProvider(providerVal)) {
					const endpointVal = endpointInput.value.trim();
					if (!endpointVal) {
						testSpinner.style.display = 'none';
						testBtn.disabled = false;
						show(false, 'Please enter a custom endpoint URL to test.');
						return;
					}
					customUrlVal = endpointVal;
				}

				if (!apiKeyVal) {
					testSpinner.style.display = 'none';
					testBtn.disabled = false;
					show(false, 'Please enter an API Key to test connection.');
					return;
				}

				testSpinner.textContent = `Testing connection with model: ${selectedModel}...`;

				// Perform test connection
				const res = await this.agentCredentialService.testConnection(providerVal, apiKeyVal, selectedModel, customUrlVal);
				testSpinner.style.display = 'none';
				testBtn.disabled = false;
				if (res.success) {
					show(true, `Connection Successful!\n\nVerified with model: ${selectedModel}\nResponse:\n${res.message}`);
				} else {
					show(false, `Connection Failed using model ${selectedModel}:\n${res.message}`);
				}
			} catch (err) {
				testSpinner.style.display = 'none';
				testBtn.disabled = false;
				show(false, `Error running connection test: ${err.message || err}`);
			}
		};

		const saveBtn = append(btnRow, settingsButton('Save Credential', 'primary'));
		saveBtn.onclick = async () => {
			const nameVal = nameInput.value.trim();
			const keyVal = keyInput.value.trim();
			const providerVal = provSelect.value;
			let customUrlVal: string | undefined = undefined;

			if (isOpenAICompatibleProvider(providerVal)) {
				const endpointVal = endpointInput.value.trim();
				if (!endpointVal) {
					this.notificationService.warn('Please enter custom endpoint URL.');
					endpointInput.focus();
					return;
				}
				customUrlVal = endpointVal;
			}

			if (!keyVal) {
				this.notificationService.warn('Please enter API Key string.');
				keyInput.focus();
				return;
			}

			const finalName = nameVal || `${providerVal} Connection`;
			const createdCred = await this.agentCredentialService.addCredential(finalName, providerVal, keyVal, customUrlVal);
			// UI-189: the picker shows the new card; the form starts empty again
			this.storeSelectedCard(createdCred.id);
			this._addCredentialForm = undefined;

			if (fetchedModelsList.length > 0) {
				await this.agentCredentialService.updateCredential({
					...createdCred,
					cachedModels: fetchedModelsList,
					connectionStatus: 'connected' as const,
					connectionMessage: `Connected successfully (retrieved model: ${testModelSelect.value})`,
					lastVerifiedAt: Date.now()
				});
			}

			this.notificationService.status(`Credential '${finalName}' saved securely!`, { hideAfter: 3000 });
			await this.renderContent(container, targetDocument);
		};
	}

	// ------------------------------------------------------------------ Voice & Audio Models

	private async renderVoiceModelsTab(page: HTMLElement, container: HTMLElement, targetDocument: Document): Promise<void> {
		pageHeader(page, 'Voice & Audio Input Models', 'Configure speech-to-text models for Agent Central. Spoken audio is recorded and transcribed into prompt text using your active default model.');

		const activeModel = await this.voiceModelService.getActiveVoiceModel();
		const allModels = await this.voiceModelService.getVoiceModels();
		const credentials = await this.agentCredentialService.getCredentials();
		const providerName = (p: VoiceModelProvider) => p === 'gemini' ? 'Google Gemini' : (p === 'openai' ? 'OpenAI' : (p === 'aliyun' ? 'Alibaba Cloud Model Studio' : 'Custom Endpoint'));

		// Section 1: Active default model
		const activeSec = section(page, 'Active Default Model');
		const activeCard = append(activeSec, $('div.aas-card.aas-card-highlight.aas-active-voice-card'));
		const activeRow = append(activeCard, $('div.aas-row'));
		append(activeRow, $('div.aas-row-lead', undefined, renderIcon(Codicon.mic)));
		const activeLeft = append(activeRow, $('div.aas-row-main'));
		const activeTitle = append(activeLeft, $('div.aas-title-line', undefined, $('span.aas-name', undefined, activeModel ? activeModel.name : 'None Selected')));
		if (activeModel) {
			append(activeTitle, settingsPill('Active in Agent Central', 'success'));
			append(activeLeft, $('div.aas-meta', undefined,
				$('span', undefined, `Provider: ${providerName(activeModel.provider)}`),
				$('span.aas-meta-sep'),
				$('span', undefined, `Model ID: ${activeModel.modelId}`)
			));
			const hasKey = await this.voiceModelService.hasKey(activeModel);
			const statusCls = !hasKey ? '.aas-text-warning' : activeModel.connectionStatus === 'connected' ? '.aas-text-success' : activeModel.connectionStatus === 'error' ? '.aas-text-danger' : '';
			append(activeLeft, $(`div.aas-meta.aas-active-voice-status${statusCls}`, undefined, hasKey
				? activeModel.connectionMessage || 'Ready for speech transcription'
				: `Not ready yet: no API key for ${providerName(activeModel.provider)}. Add one under AI LLM Providers.`)); // (UI-284)

			const activeTestBtn = append(append(activeRow, $('div.aas-row-actions')), settingsButton('Test Active Model', 'secondary'));
			activeTestBtn.onclick = async () => {
				activeTestBtn.disabled = true;
				setButtonLabel(activeTestBtn, 'Testing...');
				const res = await this.voiceModelService.testVoiceModel(activeModel);
				activeTestBtn.disabled = false;
				setButtonLabel(activeTestBtn, 'Test Active Model');
				if (res.success) {
					this.notificationService.info(`[Voice Model Test] ${res.message}`);
				} else {
					this.notificationService.error(`[Voice Model Test] ${res.message}`);
				}
				await this.renderContent(container, targetDocument);
			};
		} else {
			append(activeLeft, $('div.aas-meta', undefined, 'No voice model selected. Please choose or add a model below.'));
		}

		// Section 2: configured voice models
		const addModelToggleBtn = settingsButton('Add Voice Model', 'primary', { icon: Codicon.add });
		const listSec = section(page, 'Available Voice & Audio Models', addModelToggleBtn);

		// Edit Voice Model modal (opened from a model's error pill)
		const openEditModal = (model: IVoiceModel) => this.openVoiceModelEditor(model, credentials, container, targetDocument);

		// Default model first, the rest in the order they were added
		const orderedModels = [...allModels].sort((a, b) => Number(b.id === activeModel?.id) - Number(a.id === activeModel?.id));
		if (orderedModels.length === 0) {
			append(listSec, $('div.aas-card.aas-card-empty', undefined, 'No voice models yet. Click "Add Voice Model" to register one.'));
		}
		for (const model of orderedModels) {
			const isCurrentActive = activeModel?.id === model.id;
			const card = append(listSec, $('div.aas-card.aas-voice-model-card', { 'data-voice-model': model.name }));
			const row = append(card, $('div.aas-row'));
			const infoCol = append(row, $('div.aas-row-main'));

			const titleRow = append(infoCol, $('div.aas-title-line', undefined, $('span.aas-name.aas-name-sm', undefined, model.name), settingsPill(model.provider, 'tag')));
			if (isCurrentActive) {
				append(titleRow, settingsPill('Default', 'info'));
			}
			if (model.isBuiltIn) {
				append(titleRow, settingsPill('Built-in', 'neutral'));
			}

			const metaRow = append(infoCol, $('div.aas-meta'));
			append(metaRow, $('span', undefined, `Model ID: ${model.modelId}`));

			let keyLabelText: string;
			let keyCls = '';
			if (model.credentialId) {
				const matched = credentials.find(c => c.id === model.credentialId);
				keyLabelText = `Key: Linked to ${matched ? matched.name : 'Credential'}`;
			} else if (model.apiKey) {
				keyLabelText = 'Key: Dedicated Key Configured';
				keyCls = '.aas-text-success';
			} else {
				const hasMatching = credentials.some(c =>
					(c.providerId === model.provider || (model.provider === 'gemini' && c.providerId === 'google')) && c.isEnabled !== false
				);
				if (hasMatching) {
					keyLabelText = 'Key: Auto-detect (found in AI LLM Providers)';
				} else {
					keyLabelText = 'Key: Not Configured';
					keyCls = '.aas-text-warning';
				}
			}
			append(metaRow, $('span.aas-meta-sep'));
			append(metaRow, $(`span${keyCls}`, undefined, keyLabelText));

			if (model.connectionStatus === 'connected') {
				append(metaRow, settingsPill('Verified', 'success', Codicon.check));
			} else if (model.connectionStatus === 'error') {
				const isNoKey = model.connectionMessage?.includes('No API key') || model.connectionMessage?.includes('No API Key');
				const errPill = append(metaRow, settingsPill(isNoKey ? 'No API Key (Click to Add)' : 'Connection Error', 'danger', Codicon.error));
				errPill.classList.add('aas-pill-clickable');
				errPill.setAttribute('role', 'button');
				errPill.tabIndex = 0;
				errPill.title = model.connectionMessage || 'Connection error. Click to enter or update the API key.';
				errPill.onclick = () => openEditModal(model);
			}

			// Action buttons
			const actionsRow = append(row, $('div.aas-row-actions'));
			if (!isCurrentActive) {
				const setDefaultBtn = append(actionsRow, settingsButton('Set as Default', 'secondary'));
				setDefaultBtn.onclick = async () => {
					await this.voiceModelService.setActiveVoiceModel(model.id);
					this.notificationService.status(`Default voice model set to: ${model.name}`, { hideAfter: 3000 });
					await this.renderContent(container, targetDocument);
				};
			}

			const testBtn = append(actionsRow, settingsButton('Test', 'secondary'));
			testBtn.onclick = async () => {
				testBtn.disabled = true;
				setButtonLabel(testBtn, 'Testing...');
				const res = await this.voiceModelService.testVoiceModel(model);
				testBtn.disabled = false;
				setButtonLabel(testBtn, 'Test');
				if (res.success) {
					this.notificationService.info(`[${model.name}] ${res.message}`);
				} else {
					this.notificationService.error(`[${model.name}] ${res.message}`);
				}
				await this.renderContent(container, targetDocument);
			};

			const delBtn = append(actionsRow, settingsButton('Delete', 'danger', { title: model.isBuiltIn ? 'Remove this built-in model. You can add it back with "Add Voice Model".' : 'Remove this voice model.' }));
			delBtn.onclick = async () => {
				const { confirmed } = await this.dialogService.confirm({
					message: `Delete voice model '${model.name}'?`,
					detail: model.isBuiltIn ? 'This built-in model will stay removed after restart. You can add it back with "Add Voice Model".' : undefined,
					primaryButton: 'Delete'
				});
				if (!confirmed) {
					return;
				}
				await this.voiceModelService.removeVoiceModel(model.id);
				this.notificationService.status(`Removed voice model '${model.name}'.`, { hideAfter: 3000 });
				await this.renderContent(container, targetDocument);
			};
		}

		// Section 3: Add / register voice model form (collapsible)
		const addFormCard = append(page, $('div.aas-card.aas-form.aas-add-voice-form'));
		addFormCard.style.display = 'none';

		addModelToggleBtn.onclick = () => {
			const isVisible = addFormCard.style.display !== 'none';
			addFormCard.style.display = isVisible ? 'none' : '';
			setButtonLabel(addModelToggleBtn, isVisible ? 'Add Voice Model' : 'Cancel');
			const iconEl = addModelToggleBtn.firstElementChild;
			if (iconEl) {
				iconEl.className = ThemeIcon.asClassName(isVisible ? Codicon.add : Codicon.close);
			}
			if (!isVisible) {
				addFormCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			}
		};

		append(addFormCard, $('div.aas-name.aas-name-sm', undefined, 'Register New Speech-to-Text Model'));
		const OTHER_MODEL = '__other__';

		// Step 1: Provider
		const provSelect = $<HTMLSelectElement>('select', { 'aria-label': 'Voice Provider' });
		for (const p of VOICE_PROVIDER_CATALOG) {
			provSelect.appendChild(option(p.id, p.label));
		}
		append(addFormCard, accField('1. Provider', accSelectWrap(provSelect)));

		// Step 2: Model (speech-to-text models of the chosen provider)
		const modelSelect = $<HTMLSelectElement>('select', { 'aria-label': 'Speech-to-Text Model' });
		const modelSelectWrap = accSelectWrap(modelSelect);
		const modelIdInput = textInput('Model ID, e.g. whisper-large-v3');
		const modelHint = $('div.aas-hint');
		append(addFormCard, accField('2. Speech-to-Text Model', modelSelectWrap, modelIdInput, modelHint));

		// Endpoint (custom provider only)
		const endpointInput = textInput('e.g. http://localhost:8000/v1/audio/transcriptions');
		const endpointGroup = append(addFormCard, accField('Endpoint URL', endpointInput));

		// Step 3: API key
		const keySourceSelect = $<HTMLSelectElement>('select', { 'aria-label': 'API Key Source' });
		const customKeyInput = textInput('Paste secret API Key (stored locally)');
		customKeyInput.type = 'password';
		customKeyInput.autocomplete = 'off';
		customKeyInput.style.display = 'none';
		const keyHint = $('div.aas-hint');
		append(addFormCard, accField('3. API Key', accSelectWrap(keySourceSelect), customKeyInput, keyHint));
		keySourceSelect.onchange = () => {
			customKeyInput.style.display = keySourceSelect.value === 'custom' ? '' : 'none';
		};

		// Step 4: Display name (auto-filled until the user edits it)
		const nameInput = textInput();
		let nameEdited = false;
		nameInput.oninput = () => { nameEdited = nameInput.value.trim().length > 0; };
		append(addFormCard, accField('4. Display Name (optional)', nameInput));

		const currentProvider = () => VOICE_PROVIDER_CATALOG.find(p => p.id === provSelect.value) ?? VOICE_PROVIDER_CATALOG[0];
		const currentModelId = () => (modelSelectWrap.style.display === 'none' || modelSelect.value === OTHER_MODEL) ? modelIdInput.value.trim() : modelSelect.value;

		const updateModelDetails = () => {
			const provider = currentProvider();
			const opt = provider.models.find(m => m.id === modelSelect.value);
			const isOther = provider.models.length === 0 || modelSelect.value === OTHER_MODEL;
			modelIdInput.style.display = isOther ? '' : 'none';
			modelHint.textContent = opt ? `${opt.description} Model ID: ${opt.id}` : (provider.id === 'custom' ? 'The model name your endpoint expects.' : 'Enter any speech-to-text model ID this provider supports.');
			if (!nameEdited) {
				nameInput.value = '';
				nameInput.placeholder = opt ? `${opt.label}` : `${provider.label} voice model`;
			}
		};

		const updateProviderDetails = () => {
			const provider = currentProvider();

			modelSelect.textContent = '';
			for (const m of provider.models) {
				modelSelect.appendChild(option(m.id, m.recommended ? `${m.label} (Recommended)` : m.label));
			}
			if (provider.models.length > 0) {
				modelSelect.appendChild(option(OTHER_MODEL, 'Other (enter model ID)...'));
			}
			modelSelectWrap.style.display = provider.models.length > 0 ? '' : 'none';
			modelIdInput.value = '';
			endpointGroup.style.display = provider.id === 'custom' ? '' : 'none';

			const matching = provider.credentialProviderIds.length === 0
				? credentials
				: credentials.filter(c => provider.credentialProviderIds.includes(c.providerId) && c.isEnabled !== false);
			keySourceSelect.textContent = '';
			for (const c of matching) {
				keySourceSelect.appendChild(option(`cred:${c.id}`, `Use saved key: ${c.name}`));
			}
			if (provider.id === 'custom') {
				keySourceSelect.appendChild(option('auto', 'No API key needed'));
			}
			keySourceSelect.appendChild(option('custom', 'Enter a dedicated API key for voice...'));
			keySourceSelect.selectedIndex = 0;
			customKeyInput.style.display = keySourceSelect.value === 'custom' ? '' : 'none';
			keyHint.classList.remove('aas-text-warning');
			if (matching.length > 0 || provider.id === 'custom') {
				keyHint.textContent = provider.id === 'custom' ? 'Only needed if your endpoint requires a Bearer token.' : `Found ${matching.length} saved ${provider.label} key(s) in AI LLM Providers.`;
			} else {
				keyHint.classList.add('aas-text-warning');
				keyHint.textContent = `No ${provider.label} key found in AI LLM Providers. Paste one here, or add it under AI LLM Providers first.`;
			}

			updateModelDetails();
		};

		provSelect.onchange = updateProviderDetails;
		modelSelect.onchange = updateModelDetails;
		updateProviderDetails();

		// Set as default checkbox
		const checkRow = append(addFormCard, $('label.aas-check'));
		const defaultCheckbox = append(checkRow, $<HTMLInputElement>('input', { type: 'checkbox', id: 'set-default-voice-model-check' }));
		defaultCheckbox.checked = true;
		append(checkRow, $('span', undefined, 'Set as Active Default voice model for Agent Central'));

		// Form action buttons
		const formBtnRow = append(addFormCard, $('div.aas-form-actions'));
		const saveModelBtn = append(formBtnRow, settingsButton('Save Voice Model', 'primary'));
		saveModelBtn.onclick = async () => {
			const providerOption = currentProvider();
			const provider = providerOption.id as VoiceModelProvider;
			const modelId = currentModelId();
			if (!modelId) {
				this.notificationService.warn('Please choose or enter a model.');
				modelIdInput.focus();
				return;
			}
			const name = nameInput.value.trim() || nameInput.placeholder || `${providerOption.label} voice model`;
			const isDefault = defaultCheckbox.checked;

			let credentialId: string | undefined = undefined;
			let apiKey: string | undefined = undefined;

			if (keySourceSelect.value.startsWith('cred:')) {
				credentialId = keySourceSelect.value.substring(5);
			} else if (keySourceSelect.value === 'custom') {
				apiKey = customKeyInput.value.trim();
				if (!apiKey) {
					this.notificationService.warn('Please enter an API Key or select an existing credential.');
					customKeyInput.focus();
					return;
				}
			}

			const customUrl = provider === 'custom' ? endpointInput.value.trim() : undefined;
			if (provider === 'custom' && !customUrl) {
				this.notificationService.warn('Please enter the endpoint URL of your speech-to-text service.');
				endpointInput.focus();
				return;
			}

			saveModelBtn.disabled = true;
			setButtonLabel(saveModelBtn, 'Saving & testing...');
			const added = await this.voiceModelService.addVoiceModel({
				name,
				provider,
				modelId,
				apiKey,
				credentialId,
				customUrl,
				isDefault
			});
			const test = await this.voiceModelService.testVoiceModel(added);
			if (!test.success) {
				this.notificationService.warn(`Voice model "${name}" saved, but the connection test failed: ${test.message}`);
				await this.renderContent(container, targetDocument);
				return;
			}

			this.notificationService.status(`Voice model "${name}" registered successfully!`, { hideAfter: 3000 });
			await this.renderContent(container, targetDocument);
		};
	}

	/** The "Configure Voice Model" modal (name, model id, key source, endpoint, test, save). */
	private openVoiceModelEditor(model: IVoiceModel, credentials: readonly { id: string; name: string; providerId: string }[], container: HTMLElement, targetDocument: Document): void {
		const editOverlay = $('div.aas-modal-overlay');
		const modalBox = append(editOverlay, $('div.aas-modal', { role: 'dialog', 'aria-label': 'Configure Voice Model' }));

		const modalHeader = append(modalBox, $('div.aas-modal-header'));
		append(modalHeader, $('div', undefined, $('h3.aas-modal-title', undefined, 'Configure Voice Model'), $('div.aas-desc', undefined, model.name)));
		const closeBtn = append(modalHeader, accIconButton(Codicon.close, 'Close'));
		closeBtn.onclick = () => editOverlay.remove();

		const form = append(modalBox, $('div.aas-form'));
		const nameInp = textInput('', model.name);
		append(form, accField('Display Name', nameInp));
		const modelIdInp = textInput('', model.modelId);
		append(form, accField('Model Identifier', modelIdInp));

		const keySrcSelect = $<HTMLSelectElement>('select', { 'aria-label': 'API Key Source' });
		keySrcSelect.appendChild(option('auto', 'Auto-detect from configured AI LLM Providers'));
		for (const c of credentials) {
			keySrcSelect.appendChild(option(`cred:${c.id}`, `Link to Credential: ${c.name} (${c.providerId})`, model.credentialId === c.id));
		}
		const isCustomKey = !!model.apiKey;
		keySrcSelect.appendChild(option('custom', 'Enter Dedicated API Key for Voice...', isCustomKey));
		const dedicatedKeyInp = textInput(model.provider === 'gemini' ? 'Paste Google Gemini API Key (AIzaSy...)' : 'Paste API Key', model.apiKey || '');
		dedicatedKeyInp.type = 'password';
		dedicatedKeyInp.autocomplete = 'off';
		dedicatedKeyInp.style.display = isCustomKey ? '' : 'none';
		keySrcSelect.onchange = () => {
			dedicatedKeyInp.style.display = keySrcSelect.value === 'custom' ? '' : 'none';
		};
		append(form, accField('API Key Source', accSelectWrap(keySrcSelect), dedicatedKeyInp));

		// Custom endpoint (custom provider only)
		const endpInp = textInput('e.g. http://localhost:8000/v1/audio/transcriptions', model.customUrl || '');
		const endpGrp = append(form, accField('Custom Endpoint URL', endpInp));
		endpGrp.style.display = model.provider === 'custom' ? '' : 'none';

		// Inline test result
		const resultBox = append(modalBox, $('div.aas-result'));
		resultBox.style.display = 'none';
		const resultIcon = append(resultBox, renderIcon(Codicon.pass));
		const resultText = append(resultBox, $('span.aas-result-text'));

		const keySource = (): { apiKey: string | undefined; credentialId: string | undefined } => {
			if (keySrcSelect.value === 'custom') {
				return { apiKey: dedicatedKeyInp.value.trim() || undefined, credentialId: undefined };
			} else if (keySrcSelect.value.startsWith('cred:')) {
				return { apiKey: undefined, credentialId: keySrcSelect.value.substring(5) };
			}
			return { apiKey: undefined, credentialId: undefined };
		};

		const btnRow = append(modalBox, $('div.aas-modal-actions'));
		const modalTestBtn = append(btnRow, settingsButton('Test Connection', 'secondary'));
		modalTestBtn.onclick = async () => {
			modalTestBtn.disabled = true;
			setButtonLabel(modalTestBtn, 'Testing...');
			resultBox.style.display = 'none';

			// the test uses the typed key as is (an empty dedicated key is tested as empty)
			const src = keySource();
			const testCandidate: IVoiceModel = {
				...model,
				name: nameInp.value.trim() || model.name,
				modelId: modelIdInp.value.trim() || model.modelId,
				apiKey: keySrcSelect.value === 'custom' ? dedicatedKeyInp.value.trim() : src.apiKey,
				credentialId: src.credentialId,
				customUrl: endpInp.value.trim() || undefined
			};

			const res = await this.voiceModelService.testVoiceModel(testCandidate);
			modalTestBtn.disabled = false;
			setButtonLabel(modalTestBtn, 'Test Connection');
			showResult(resultBox, resultText, resultIcon, res.success, res.message);
		};
		append(btnRow, $('span.acc-spacer'));

		const cancelBtn = append(btnRow, settingsButton('Cancel', 'secondary'));
		cancelBtn.onclick = () => editOverlay.remove();

		const saveEditBtn = append(btnRow, settingsButton('Save Changes', 'primary'));
		saveEditBtn.onclick = async () => {
			const src = keySource();
			const updated: IVoiceModel = {
				...model,
				name: nameInp.value.trim() || model.name,
				modelId: modelIdInp.value.trim() || model.modelId,
				apiKey: src.apiKey,
				credentialId: src.credentialId,
				customUrl: endpInp.value.trim() || undefined
			};

			await this.voiceModelService.updateVoiceModel(updated);
			this.notificationService.status(`Voice model '${updated.name}' updated successfully!`, { hideAfter: 3000 });
			editOverlay.remove();
			await this.renderContent(container, targetDocument);
		};

		// inside the Settings overlay, so it sits above the panel and gets the same theme tokens
		(this.container ?? targetDocument.body).appendChild(editOverlay);
	}

	// ------------------------------------------------------------------ Agent Customizations

	private renderCustomizationsTab(page: HTMLElement): void {
		this._customizationsDisposables.clear();
		const store = this._customizationsDisposables;
		const homePath = this.pathService.userHome({ preferLocal: true }).fsPath;

		pageHeader(page, 'Agent Customizations', 'AnyAgent keeps everything that is not stored in a workspace (templates, components, workflow run history) in one global folder. Workflows, agents and tickets always live inside a workspace you choose.');

		const sec = section(page, 'Global Folders');
		const formCard = append(sec, $('div.aas-card.aas-form.aas-global-folders-form'));

		interface IPathRow { readonly input: HTMLInputElement; readonly hint: HTMLElement }
		const createPathRow = (label: string, storageKey: string, placeholder: string, browseTitle: string): IPathRow => {
			const input = textInput(placeholder, this._storageService.get(storageKey, StorageScope.PROFILE, ''));
			input.setAttribute('aria-label', label);
			const browseBtn = settingsButton('Browse', 'secondary', { icon: Codicon.folderOpened, title: browseTitle });
			browseBtn.setAttribute('aria-label', browseTitle);
			const hint = $('div.aas-hint');
			append(formCard, accField(label, $('div.aas-input-row', undefined, input, browseBtn), hint));
			store.add(addDisposableListener(browseBtn, 'click', async () => {
				// The system folder picker also grants macOS access to the chosen folder
				const current = input.value.trim();
				const res = await this.fileDialogService.showOpenDialog({
					canSelectFolders: true,
					canSelectFiles: false,
					canSelectMany: false,
					defaultUri: current && !validateGlobalPathInput(current) ? URI.file(expandHomePath(current, homePath)) : URI.file(homePath),
					title: browseTitle
				});
				if (res && res.length > 0) {
					input.value = res[0].fsPath;
					updateHints();
				}
			}));
			store.add(addDisposableListener(input, 'input', () => updateHints()));
			return { input, hint };
		};

		const rootRow = createPathRow('AnyAgent Global Folder', ANYAGENT_GLOBAL_DATA_PATH_KEY, `Default: ${DEFAULT_ANYAGENT_GLOBAL_DATA_PATH}`, 'Choose the AnyAgent global folder');
		// CI-186: the AnyAgent folder is shared by the computer; the template / component folders belong to the signed-in account
		const typeKey = accountStorageKey(ANYAGENT_GLOBAL_ENTITY_TYPE_PATH_KEY, this._storageService);
		const componentKey = accountStorageKey(ANYAGENT_GLOBAL_ENTITY_COMPONENT_PATH_KEY, this._storageService);
		const typeRow = createPathRow('Global Custom Modules (Templates) Storage Path', typeKey, `Default: <global folder>/${AnyAgentGlobalSubfolder.EntityType}`, 'Choose the global templates folder');
		const componentRow = createPathRow('Global Components Storage Path', componentKey, `Default: <global folder>/${AnyAgentGlobalSubfolder.EntityComponent}`, 'Choose the global components folder');

		const resolveFromInputs = () => {
			const base = resolveAnyAgentGlobalPaths({ globalDataPath: rootRow.input.value }, homePath).root;
			const accountRoot = `${base.replace(/[\\/]+$/, '')}/${AnyAgentGlobalSubfolder.Accounts}/${currentAccountFolderPart(this._storageService)}`;
			const paths = resolveAnyAgentGlobalPaths({ globalDataPath: accountRoot, entityTypePath: typeRow.input.value, entityComponentPath: componentRow.input.value }, homePath);
			return { ...paths, root: base, accountRoot };
		};
		const updateHints = () => {
			const paths = resolveFromInputs();
			const hintFor = (row: IPathRow, effective: string, extra?: string) => {
				const error = validateGlobalPathInput(row.input.value);
				row.hint.classList.toggle('aas-text-danger', !!error);
				row.hint.textContent = error ?? `In use: ${effective}${extra ? ` ${extra}` : ''}`;
			};
			hintFor(rootRow, paths.root, `(your account's own data is in ${paths.accountRoot})`);
			hintFor(typeRow, paths.entityType);
			hintFor(componentRow, paths.entityComponent);
		};
		updateHints();

		const btnRow = append(formCard, $('div.aas-form-actions'));
		const saveBtn = append(btnRow, settingsButton('Save Changes', 'primary'));
		store.add(addDisposableListener(saveBtn, 'click', async () => {
			const rows: Array<[IPathRow, string]> = [[rootRow, ANYAGENT_GLOBAL_DATA_PATH_KEY], [typeRow, typeKey], [componentRow, componentKey]];
			for (const [row] of rows) {
				const error = validateGlobalPathInput(row.input.value);
				if (error) {
					this.notificationService.error(error);
					row.input.focus();
					return;
				}
			}
			// The global folder must be usable: create it now; on a permission error stop and keep the old setting
			const rootUri = URI.file(resolveFromInputs().root);
			try {
				if (!await this.fileService.exists(rootUri)) {
					await this.fileService.createFolder(rootUri);
				}
			} catch (err) {
				this.notificationService.error(isFolderPermissionError(err)
					? getFolderNotAccessibleMessage(rootUri.fsPath)
					: `Could not create the global folder "${rootUri.fsPath}": ${(err as Error | undefined)?.message || err}`);
				// CI-61: nothing was saved; show the folders that stay in use (the refused path is named in the error)
				for (const [row, key] of rows) {
					row.input.value = this._storageService.get(key, StorageScope.PROFILE, '');
				}
				updateHints();
				rootRow.input.focus();
				return;
			}
			for (const [row, key] of rows) {
				const value = row.input.value.trim();
				if (value) {
					this._storageService.store(key, value, StorageScope.PROFILE, StorageTarget.USER);
				} else {
					this._storageService.remove(key, StorageScope.PROFILE);
				}
			}
			updateHints();
			this.notificationService.status('AnyAgent global folder settings saved.', { hideAfter: 3000 });
		}));
	}

	// ------------------------------------------------------------------ General / Appearance (no settings yet)

	private renderGenericTab(page: HTMLElement, tabId: AccountPanelTab): void {
		const item = NAV_GROUPS.flatMap(g => g.items).find(i => i.id === tabId);
		const label = item?.label ?? tabId;
		pageHeader(page, label, `Customize settings and configuration options for ${label}.`);
		const card = append(page, $('div.aas-card.aas-card-empty'));
		append(card, $('div.aas-row-lead', undefined, renderIcon(item?.icon ?? Codicon.settings)));
		append(card, $('div', undefined, `Any Agent ${label} settings framework is ready. Custom settings will be populated here.`));
	}
}
