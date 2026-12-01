/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { $, addDisposableListener, append, getActiveDocument } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { ANYAGENT_GLOBAL_DATA_PATH_KEY, ANYAGENT_GLOBAL_ENTITY_COMPONENT_PATH_KEY, ANYAGENT_GLOBAL_ENTITY_TYPE_PATH_KEY, AnyAgentGlobalSubfolder, DEFAULT_ANYAGENT_GLOBAL_DATA_PATH, expandHomePath, getFolderNotAccessibleMessage, isFolderPermissionError, resolveAnyAgentGlobalPaths, validateGlobalPathInput } from '../../customModules/common/anyagentGlobalPaths.js';
import { createTrustedTypesPolicy } from '../../../../base/browser/trustedTypes.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { AccountSignInModal } from './accountSignInModal.js';
import { ALIYUN_MODEL_STUDIO_REGIONS, ALIYUN_PROVIDER_ID, IAgentCredentialService, IAgentModelReference, isNonChatModelId, isOpenAICompatibleProvider } from '../../agentsManager/common/agentsManager.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IVoiceModel, IVoiceModelService, VOICE_PROVIDER_CATALOG, VoiceModelProvider } from '../../voiceModels/common/voiceModel.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { RequestChannelClient } from '../../../../platform/request/common/requestIpc.js';
import { CredentialsSettingsTab } from './credentialsSettingsTab.js';
import { formatContextLength, formatPerMillion, getModelPriceCatalog, IModelPriceCatalog, lookupModelPrice } from '../../agentsManager/browser/modelPricing.js';

export type AccountPanelTab = 'Account' | 'General' | 'Permissions' | 'Credentials' | 'Appearance' | 'Models' | 'VoiceModels' | 'Customizations';

const ttPolicy = createTrustedTypesPolicy('accountManagementDialog', { createHTML: value => value });

/** The overlay of the most recently opened account dialog, per document (shared across instances so only one is shown). */
const activeAccountModalOverlays = new WeakMap<Document, HTMLElement>();
/** The injected keyframe `<style>` element, per document. */
const modalStyleElements = new WeakMap<Document, HTMLStyleElement>();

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
		@IPathService private readonly pathService: IPathService
	) {
		super();
	}

	/** The Credentials tab (CI-34); cleared whenever a tab is rendered again or the dialog closes. */
	private readonly _credentialsDisposables = this._register(new DisposableStore());

	/** Listeners of the Agent Customizations tab; cleared whenever the tab is rendered again or the dialog closes. */
	private readonly _customizationsDisposables = this._register(new DisposableStore());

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

	private setElementHTML(element: HTMLElement, html: string): void {
		if (ttPolicy) {
			element.innerHTML = ttPolicy.createHTML(html) as unknown as string;
		} else {
			element.innerHTML = html;
		}
	}

	private async createModal(): Promise<void> {
		const targetDocument = getActiveDocument();

		// Remove any existing modal
		const existing = activeAccountModalOverlays.get(targetDocument);
		if (existing && existing.isConnected) {
			existing.remove();
		}

		// Overlay
		const overlay = targetDocument.createElement('div');
		overlay.className = 'anyagent-account-modal-overlay';
		overlay.style.cssText = `
			position: fixed;
			top: 0;
			left: 0;
			width: 100vw;
			height: 100vh;
			background: rgba(0, 0, 0, 0.75);
			backdrop-filter: blur(12px);
			-webkit-backdrop-filter: blur(12px);
			z-index: 99999999;
			display: flex;
			align-items: center;
			justify-content: center;
			animation: anyagentFadeIn 0.15s ease-out;
		`;


		// Keyframe style if not injected
		if (!modalStyleElements.get(targetDocument)?.isConnected) {
			const style = targetDocument.createElement('style');
			style.id = 'anyagent-modal-styles';
			modalStyleElements.set(targetDocument, style);
			this.setElementHTML(style, `
				@keyframes anyagentFadeIn {
					from { opacity: 0; }
					to { opacity: 1; }
				}
				@keyframes anyagentSlideUp {
					from { transform: translateY(16px); opacity: 0; }
					to { transform: translateY(0); opacity: 1; }
				}
			`);
			targetDocument.head.appendChild(style);
		}

		// Dialog Container (Settings Panel layout matching AnyAgent Theme)
		const dialog = targetDocument.createElement('div');
		dialog.className = 'anyagent-account-dialog';
		dialog.style.cssText = `
			width: min(1120px, 92vw);
			height: min(760px, 88vh);
			background: #1e1e1e;
			border: 1px solid #2a2a2a;
			border-radius: 12px;
			box-shadow: 0 20px 40px rgba(0, 0, 0, 0.6);
			display: flex;
			flex-direction: column;
			overflow: hidden;
			color: #cccccc;
			font-family: var(--vscode-font-family);
			animation: anyagentSlideUp 0.2s ease-out;
		`;

		// Header Bar
		const header = targetDocument.createElement('div');
		header.style.cssText = `
			height: 52px;
			background: #181818;
			border-bottom: 1px solid #2a2a2a;
			padding: 0 20px;
			display: flex;
			align-items: center;
			justify-content: space-between;
		`;

		const title = targetDocument.createElement('div');
		title.style.cssText = `
			font-size: 14px;
			font-weight: 600;
			color: #888888;
			letter-spacing: 0.3px;
		`;
		this.setElementHTML(title, `Settings <span style="color:#555555;margin:0 6px;">—</span> <span style="color:#ffffff;" id="anyagent-panel-tab-title">${this.activeTab}</span>`);
		this.tabTitleSpan = (title.lastElementChild as HTMLElement | null) ?? undefined;

		const closeBtn = targetDocument.createElement('button');
		this.setElementHTML(closeBtn, '\u2715');
		closeBtn.style.cssText = `
			background: transparent;
			border: none;
			color: #888888;
			font-size: 16px;
			cursor: pointer;
			padding: 4px 8px;
			border-radius: 4px;
			transition: all 0.15s ease;
		`;
		closeBtn.onmouseenter = () => { closeBtn.style.color = '#ffffff'; closeBtn.style.background = '#2a2a2a'; };
		closeBtn.onmouseleave = () => { closeBtn.style.color = '#888888'; closeBtn.style.background = 'transparent'; };
		closeBtn.onclick = () => this.close();

		header.appendChild(title);
		header.appendChild(closeBtn);
		dialog.appendChild(header);

		// Layout: Sidebar (Left) + Content (Right)
		const mainBody = targetDocument.createElement('div');
		mainBody.style.cssText = `
			flex: 1;
			display: flex;
			overflow: hidden;
		`;

		const sidebar = targetDocument.createElement('div');
		sidebar.style.cssText = `
			width: 240px;
			background: #181818;
			border-right: 1px solid #2a2a2a;
			padding: 16px 12px;
			overflow-y: auto;
			display: flex;
			flex-direction: column;
			gap: 4px;
		`;

		// Sidebar Navigation Configuration
		const navGroups = [
			{
				section: 'User & System',
				items: [
					{ id: 'Account', label: 'Account Profile' },
					{ id: 'General', label: 'General' },
					{ id: 'Permissions', label: 'Workspace Permissions' },
					{ id: 'Credentials', label: 'Credentials' }
				]
			},
			{
				section: 'Environment',
				items: [
					{ id: 'Appearance', label: 'Appearance & Theme' },
					{ id: 'Models', label: 'AI LLM Providers' },
					{ id: 'VoiceModels', label: 'Voice & Audio Models' },
					{ id: 'Customizations', label: 'Agent Customizations' }
				]
			}
		];

		const contentArea = targetDocument.createElement('div');
		contentArea.style.cssText = `
			flex: 1;
			padding: 28px 36px;
			overflow-y: auto;
			background: #141414;
		`;

		const renderNav = () => {
			sidebar.textContent = '';
			navGroups.forEach(group => {
				const groupTitle = targetDocument.createElement('div');
				groupTitle.style.cssText = `font-size: 11px; text-transform: uppercase; color: #555555; font-weight: 600; padding: 6px 12px; margin-top: 4px;`;
				groupTitle.textContent = group.section;
				sidebar.appendChild(groupTitle);

				group.items.forEach(item => {
					const btn = targetDocument.createElement('button');
					const isActive = this.activeTab === item.id;
					btn.style.cssText = `
						width: 100%;
						text-align: left;
						background: ${isActive ? '#2563eb' : 'transparent'};
						color: ${isActive ? '#ffffff' : '#aaaaaa'};
						border: none;
						border-radius: 6px;
						padding: 8px 12px;
						font-size: 13px;
						font-weight: ${isActive ? '600' : '500'};
						cursor: pointer;
						transition: all 0.15s ease;
					`;
					btn.textContent = item.label;
					btn.onmouseenter = () => {
						if (!isActive) {
							btn.style.background = 'rgba(255, 255, 255, 0.08)';
							btn.style.color = '#ffffff';
						}
					};
					btn.onmouseleave = () => {
						if (!isActive) {
							btn.style.background = 'transparent';
							btn.style.color = '#aaaaaa';
						}
					};
					btn.onclick = async () => {
						this.activeTab = item.id as AccountPanelTab;
						const tabTitleSpan = this.tabTitleSpan;
						if (tabTitleSpan) {
							tabTitleSpan.textContent = this.activeTab;
						}
						renderNav();
						await this.renderContent(contentArea, targetDocument);
					};
					sidebar.appendChild(btn);
				});
			});
		};

		this.renderNavFn = renderNav;
		renderNav();
		mainBody.appendChild(sidebar);
		mainBody.appendChild(contentArea);
		dialog.appendChild(mainBody);
		overlay.appendChild(dialog);

		// Synchronously append to target document body
		targetDocument.body.appendChild(overlay);
		this.container = overlay;
		activeAccountModalOverlays.set(targetDocument, overlay);

		// Asynchronously populate content safely
		try {
			await this.renderContent(contentArea, targetDocument);
		} catch (err) {
			console.error('Failed to populate Account Panel content:', err);
		}
	}

	private async renderContent(container: HTMLElement, targetDocument: Document): Promise<void> {
		container.textContent = '';
		this._credentialsDisposables.clear();

		if (this.activeTab === 'Account') {
			await this.renderAccountTab(container, targetDocument);
		} else if (this.activeTab === 'Permissions') {
			await this.renderPermissionsTab(container, targetDocument);
		} else if (this.activeTab === 'Credentials') {
			// CI-34: Settings → Credentials
			this._credentialsDisposables.clear();
			const tab = this._credentialsDisposables.add(this.instantiationService.createInstance(CredentialsSettingsTab));
			await tab.render(container, targetDocument);
		} else if (this.activeTab === 'Models') {
			await this.renderModelsTab(container, targetDocument);
		} else if (this.activeTab === 'VoiceModels') {
			await this.renderVoiceModelsTab(container, targetDocument);
		} else if (this.activeTab === 'Customizations') {
			await this.renderCustomizationsTab(container, targetDocument);
		} else {
			await this.renderGenericTab(container, targetDocument, this.activeTab);
		}
	}

	private async renderAccountTab(container: HTMLElement, targetDocument: Document): Promise<void> {
		// Header Description
		const header = targetDocument.createElement('div');
		header.style.marginBottom = '24px';
		this.setElementHTML(header, `
			<h3 style="margin:0 0 8px 0;font-size:18px;font-weight:600;color:#ffffff;">Account Profile</h3>
			<p style="margin:0;font-size:13px;color:#888888;line-height:1.5;">Manage your Any Agent brand accounts, single sign-on preferences, and subscription details.</p>
		`);
		container.appendChild(header);

		// Active Plan (Antigravity Style)
		const planCard = targetDocument.createElement('div');
		planCard.style.cssText = `
			background: #1c1c1c;
			border: 1px solid #2a2a2a;
			border-radius: 8px;
			padding: 16px 20px;
			margin-bottom: 24px;
			display: flex;
			align-items: center;
			justify-content: space-between;
		`;

		const planLeft = targetDocument.createElement('div');
		this.setElementHTML(planLeft, `
			<div style="font-size:12px;color:#888888;margin-bottom:4px;">Active Plan</div>
			<div style="font-size:15px;font-weight:600;color:#ffffff;">Any Agent AI Pro Plan</div>
		`);

		const planBtn = targetDocument.createElement('button');
		planBtn.style.cssText = `
			background: #38bdf8;
			color: #0f172a;
			border: none;
			border-radius: 6px;
			padding: 8px 16px;
			font-size: 12px;
			font-weight: 600;
			cursor: pointer;
		`;
		planBtn.textContent = 'Upgrade Plan';
		planBtn.onclick = () => {
			this.notificationService.info('Any Agent Pro Plan is active.');
		};

		planCard.appendChild(planLeft);
		planCard.appendChild(planBtn);
		container.appendChild(planCard);

		// Identity Providers Section
		const sectionTitle = targetDocument.createElement('h4');
		sectionTitle.style.cssText = `margin: 0 0 16px 0; font-size: 14px; font-weight: 600; color: #ffffff; border-bottom: 1px solid #2a2a2a; padding-bottom: 8px;`;
		sectionTitle.textContent = 'Connected Identity Providers';
		container.appendChild(sectionTitle);

		const grid = targetDocument.createElement('div');
		grid.style.cssText = `display: grid; grid-template-columns: 1fr; gap: 16px; margin-bottom: 24px;`;
		container.appendChild(grid);

		// Check session states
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

		// Google Provider Card
		grid.appendChild(this.createProviderCard(
			targetDocument,
			'Google',
			'Google Cloud & Any Agent AI OAuth Authentication.',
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
				this.renderAccountTab(container, targetDocument);
			}
		));

		// GitHub Provider Card
		grid.appendChild(this.createProviderCard(
			targetDocument,
			'GitHub',
			'GitHub repository synchronization & OAuth access.',
			false,
			undefined,
			'Connect GitHub',
			async () => {
				this.notificationService.info('GitHub Authentication configuration is ready in resources/auth.');
			}
		));

		// Microsoft Provider Card
		grid.appendChild(this.createProviderCard(
			targetDocument,
			'Microsoft',
			'Microsoft Azure AD & Enterprise SSO login.',
			false,
			undefined,
			'Connect Microsoft',
			async () => {
				this.notificationService.info('Microsoft Authentication configuration is ready in resources/auth.');
			}
		));

		// Apple Provider Card
		grid.appendChild(this.createProviderCard(
			targetDocument,
			'Apple',
			'Apple Account SSO integration.',
			false,
			undefined,
			'Connect Apple',
			async () => {
				this.notificationService.info('Apple Authentication configuration is ready in resources/auth.');
			}
		));
	}

	private createProviderCard(
		targetDocument: Document,
		providerName: string,
		desc: string,
		isConnected: boolean,
		accountLabel: string | undefined,
		actionText: string,
		onAction: () => void
	): HTMLElement {
		const card = targetDocument.createElement('div');
		card.style.cssText = `
			background: #181818;
			border: 1px solid #2a2a2a;
			border-radius: 8px;
			padding: 16px 20px;
			display: flex;
			align-items: center;
			justify-content: space-between;
			transition: all 0.15s ease;
		`;

		const left = targetDocument.createElement('div');
		left.style.cssText = `display:flex; flex-direction:column; gap:4px;`;

		const nameContainer = targetDocument.createElement('div');
		nameContainer.style.cssText = `display:flex; align-items:center; gap:8px;`;

		const name = targetDocument.createElement('span');
		name.style.cssText = `font-size: 14px; font-weight: 600; color: #ffffff;`;
		name.textContent = providerName;

		const badge = targetDocument.createElement('span');
		badge.style.cssText = `
			font-size: 10px;
			font-weight: 600;
			padding: 2px 6px;
			border-radius: 4px;
			background: ${isConnected ? '#15803d' : '#3f3f46'};
			color: #ffffff;
		`;
		badge.textContent = isConnected ? 'CONNECTED' : 'NOT CONNECTED';

		nameContainer.appendChild(name);
		nameContainer.appendChild(badge);

		const accountInfo = targetDocument.createElement('div');
		accountInfo.style.cssText = `font-size: 12px; color: ${isConnected ? '#4ade80' : '#888888'};`;
		accountInfo.textContent = isConnected && accountLabel ? `Account: ${accountLabel}` : desc;

		left.appendChild(nameContainer);
		left.appendChild(accountInfo);

		const actionBtn = targetDocument.createElement('button');
		actionBtn.style.cssText = `
			background: ${isConnected ? '#b91c1c' : '#27272a'};
			color: #ffffff;
			border: 1px solid #3f3f46;
			border-radius: 6px;
			padding: 6px 14px;
			font-size: 12px;
			font-weight: 500;
			cursor: pointer;
			transition: all 0.15s ease;
		`;
		actionBtn.textContent = actionText;
		actionBtn.onmouseenter = () => { actionBtn.style.borderColor = '#52525b'; };
		actionBtn.onmouseleave = () => { actionBtn.style.borderColor = '#3f3f46'; };
		actionBtn.onclick = onAction;

		card.appendChild(left);
		card.appendChild(actionBtn);

		return card;
	}

	private async renderPermissionsTab(container: HTMLElement, targetDocument: Document): Promise<void> {
		this.setElementHTML(container, `
			<h3 style="margin:0 0 8px 0;font-size:18px;font-weight:600;color:#ffffff;">Workspace Permissions</h3>
			<p style="margin:0 0 20px 0;font-size:13px;color:#888888;line-height:1.5;">Configure authorization scopes for local workspaces and directories.</p>
			
			<div style="background:#1c1c1c; border:1px solid #2a2a2a; border-radius:8px; padding:16px; margin-bottom:20px;">
				<div style="font-size:14px; font-weight:600; color:#ffffff; margin-bottom:6px;">Allow Filesystem Access</div>
				<div style="font-size:12px; color:#888888; line-height:1.4;">Allows Any Agent to read and write files under project folders for task execution.</div>
				<div style="margin-top:12px; display:flex; gap:8px;">
					<button style="background:#2563eb; color:#ffffff; border:none; padding:6px 12px; border-radius:4px; font-size:12px; cursor:pointer;">Granted</button>
				</div>
			</div>
			
			<div style="background:#1c1c1c; border:1px solid #2a2a2a; border-radius:8px; padding:16px;">
				<div style="font-size:14px; font-weight:600; color:#ffffff; margin-bottom:6px;">Terminal Command Execution</div>
				<div style="font-size:12px; color:#888888; line-height:1.4;">Allows agents to execute local commands and run server builders.</div>
				<div style="margin-top:12px; display:flex; gap:8px;">
					<button style="background:#2563eb; color:#ffffff; border:none; padding:6px 12px; border-radius:4px; font-size:12px; cursor:pointer;">Granted</button>
				</div>
			</div>
		`);
	}

	/** "Default Model" picker: the model used wherever a model can be chosen but was not. */
	private async renderDefaultModelCard(container: HTMLElement, targetDocument: Document): Promise<void> {
		const credentials = (await this.agentCredentialService.getCredentials()).filter(c => c.isEnabled !== false);
		const current = this.agentCredentialService.getDefaultModel();

		const card = targetDocument.createElement('div');
		card.style.cssText = `background: #1c1c1c; border: 1px solid ${current ? '#2563eb' : '#2a2a2a'}; border-radius: 8px; padding: 14px 16px; margin-bottom: 20px; display: flex; align-items: center; gap: 16px;`;

		const textCol = targetDocument.createElement('div');
		textCol.style.cssText = `flex: 1; min-width: 0;`;
		const title = targetDocument.createElement('div');
		title.style.cssText = `font-size: 13.5px; font-weight: 600; color: #ffffff; margin-bottom: 4px;`;
		title.textContent = 'Default Model';
		const desc = targetDocument.createElement('div');
		desc.style.cssText = `font-size: 11.5px; color: #888888; line-height: 1.45;`;
		desc.textContent = 'Pre-selected everywhere you can pick a model (Agent Central chat, new agents, new prompt fields), and used whenever no model was chosen. Voice models are configured separately.';
		textCol.appendChild(title);
		textCol.appendChild(desc);
		card.appendChild(textCol);

		const select = targetDocument.createElement('select');
		select.style.cssText = `flex-shrink: 0; width: 320px; padding: 7px 10px; font-size: 12px; background: #121212; border: 1px solid #2a2a2a; border-radius: 6px; color: #ffffff; outline: none;`;
		const noneOpt = targetDocument.createElement('option');
		noneOpt.value = '';
		noneOpt.textContent = 'Not set (each feature uses its own fallback)';
		select.appendChild(noneOpt);

		let hasAny = false;
		for (const cred of credentials) {
			const models = (cred.cachedModels || []).filter(m => !isNonChatModelId(m)).sort((a, b) => a.localeCompare(b));
			if (models.length === 0) {
				continue;
			}
			hasAny = true;
			const group = targetDocument.createElement('optgroup');
			group.label = `${cred.name} (${cred.providerId})`;
			for (const m of models) {
				const opt = targetDocument.createElement('option');
				opt.value = JSON.stringify({ providerId: cred.providerId, modelId: m, credentialId: cred.id });
				const price = lookupModelPrice(this._priceCatalog, m);
				opt.textContent = price ? `${m}  ·  ~${formatPerMillion(price.input)} in / ${formatPerMillion(price.output)} out` : m;
				if (current && current.modelId === m && (current.credentialId ? current.credentialId === cred.id : current.providerId === cred.providerId)) {
					opt.selected = true;
				}
				group.appendChild(opt);
			}
			select.appendChild(group);
		}
		if (!hasAny) {
			desc.textContent += ' Add a provider below and click Refresh to load its models first.';
		}

		select.onchange = async () => {
			const ref = select.value ? JSON.parse(select.value) as IAgentModelReference : undefined;
			this.agentCredentialService.setDefaultModel(ref);
			this.notificationService.info(ref ? `Default model set to ${ref.modelId}.` : 'Default model cleared.');
			await this.renderContent(container, targetDocument);
		};
		card.appendChild(select);
		container.appendChild(card);
	}

	/** Makes clear that prices are estimates, with the catalog age and a manual refresh. */
	private renderPriceDisclaimer(container: HTMLElement, targetDocument: Document): void {
		const note = targetDocument.createElement('div');
		note.style.cssText = `display: flex; align-items: flex-start; gap: 10px; font-size: 11.5px; line-height: 1.5; color: #9ca3af; background: rgba(148, 163, 184, 0.06); border: 1px solid #2a2a2a; border-radius: 8px; padding: 10px 14px; margin-bottom: 20px;`;
		const text = targetDocument.createElement('div');
		text.style.cssText = `flex: 1;`;
		const strong = targetDocument.createElement('b');
		strong.style.color = '#e2e8f0';
		strong.textContent = 'Prices are estimates only. ';
		text.appendChild(strong);
		const updated = this._priceCatalog ? new Date(this._priceCatalog.fetchedAt).toLocaleString() : 'not available (offline?)';
		text.appendChild(targetDocument.createTextNode(`They come from public third-party catalogs (OpenRouter, LiteLLM), shown in USD per 1M tokens, and are not official provider pricing. Actual prices may differ by region, context length, discounts or recent changes — check the provider's pricing page before relying on them. "~" means the price of the base model was used. Last updated: ${updated}.`));
		note.appendChild(text);

		const refreshBtn = targetDocument.createElement('button');
		refreshBtn.style.cssText = `flex-shrink: 0; white-space: nowrap; background: rgba(255, 255, 255, 0.06); color: #e2e8f0; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 6px; padding: 4px 10px; font-size: 11px; cursor: pointer;`;
		refreshBtn.textContent = 'Refresh prices';
		refreshBtn.onclick = async () => {
			refreshBtn.disabled = true;
			refreshBtn.textContent = 'Refreshing...';
			await this.loadPriceCatalog(true);
			await this.renderContent(container, targetDocument);
		};
		note.appendChild(refreshBtn);
		container.appendChild(note);
	}

	/** Model table of one credential: estimated prices, sortable, click "Set default" for chat models. */
	private renderCredentialModelsTable(host: HTMLElement, cred: { id: string; providerId: string }, models: readonly string[], container: HTMLElement, targetDocument: Document): void {
		type SortKey = 'name' | 'input' | 'output';
		let sortKey: SortKey = 'input';
		let sortAsc = true;
		let isExpanded = false;
		const collapsedLimit = 8;

		const rows = models.map(id => ({ id, price: lookupModelPrice(this._priceCatalog, id), chat: !isNonChatModelId(id) }));
		const defaultRef = this.agentCredentialService.getDefaultModel();
		const isDefault = (id: string) => !!defaultRef && defaultRef.modelId === id && (defaultRef.credentialId ? defaultRef.credentialId === cred.id : defaultRef.providerId === cred.providerId);

		const wrap = targetDocument.createElement('div');
		host.appendChild(wrap);

		const cellCss = `padding: 5px 10px; border-bottom: 1px solid #232323; white-space: nowrap;`;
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

			const scroller = targetDocument.createElement('div');
			scroller.style.cssText = `max-height: ${isExpanded ? '360px' : 'none'}; overflow-y: auto; border: 1px solid #2a2a2a; border-radius: 6px;`;
			const table = targetDocument.createElement('table');
			table.style.cssText = `width: 100%; border-collapse: collapse; font-size: 11.5px; color: #cccccc;`;

			const thead = targetDocument.createElement('thead');
			const headRow = targetDocument.createElement('tr');
			const header = (label: string, key: SortKey | undefined, align: string) => {
				const th = targetDocument.createElement('th');
				th.style.cssText = `${cellCss} position: sticky; top: 0; background: #1a1a1a; text-align: ${align}; font-size: 10px; font-weight: 600; text-transform: uppercase; color: #777; ${key ? 'cursor: pointer; user-select: none;' : ''}`;
				th.textContent = label + (key && key === sortKey ? (sortAsc ? ' \u25B2' : ' ▼') : '');
				if (key) {
					th.title = 'Click to sort';
					th.onclick = () => {
						sortAsc = key === sortKey ? !sortAsc : true;
						sortKey = key;
						render();
					};
				}
				headRow.appendChild(th);
			};
			header('Model', 'name', 'left');
			header('Input / 1M (est.)', 'input', 'right');
			header('Output / 1M (est.)', 'output', 'right');
			header('Context', undefined, 'right');
			header('', undefined, 'right');
			thead.appendChild(headRow);
			table.appendChild(thead);

			const tbody = targetDocument.createElement('tbody');
			for (const row of visible) {
				const tr = targetDocument.createElement('tr');
				const def = isDefault(row.id);
				if (def) {
					tr.style.background = 'rgba(37, 99, 235, 0.12)';
				}
				const td = (text: string, align: string, extra = '') => {
					const cell = targetDocument.createElement('td');
					cell.style.cssText = `${cellCss} text-align: ${align}; ${extra}`;
					cell.textContent = text;
					tr.appendChild(cell);
					return cell;
				};
				const approx = row.price && row.price.matchedId !== row.id.toLowerCase() ? '~' : '';
				td(def ? `${row.id} (default)` : row.id, 'left', `font-family: monospace; color: ${def ? '#ffffff' : row.chat ? '#cccccc' : '#666666'};`);
				const priceTitle = row.price ? `Estimated, from ${row.price.source} (${row.price.matchedId}). Not an official price.` : 'No public price estimate found.';
				td(row.price ? approx + formatPerMillion(row.price.input) : '—', 'right', 'font-variant-numeric: tabular-nums;').title = priceTitle;
				td(row.price ? approx + formatPerMillion(row.price.output) : '—', 'right', 'font-variant-numeric: tabular-nums;').title = priceTitle;
				td(formatContextLength(row.price?.contextLength), 'right', 'color: #888;');
				const actionCell = td('', 'right');
				if (def) {
					actionCell.textContent = 'Default';
					actionCell.style.color = '#60a5fa';
					actionCell.style.fontWeight = '600';
				} else if (row.chat) {
					const btn = targetDocument.createElement('button');
					btn.style.cssText = `background: rgba(255, 255, 255, 0.06); color: #e2e8f0; border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 4px; padding: 1px 8px; font-size: 10.5px; cursor: pointer;`;
					btn.textContent = 'Set default';
					btn.onclick = async () => {
						this.agentCredentialService.setDefaultModel({ providerId: cred.providerId, modelId: row.id, credentialId: cred.id });
						this.notificationService.info(`Default model set to ${row.id}.`);
						await this.renderContent(container, targetDocument);
					};
					actionCell.appendChild(btn);
				} else {
					actionCell.textContent = 'non-chat';
					actionCell.style.color = '#555';
				}
				tbody.appendChild(tr);
			}
			table.appendChild(tbody);
			scroller.appendChild(table);
			wrap.appendChild(scroller);

			if (rows.length > collapsedLimit) {
				const toggle = targetDocument.createElement('a');
				toggle.style.cssText = `display: inline-block; margin-top: 6px; font-size: 10.5px; color: #38bdf8; cursor: pointer; font-weight: 600; user-select: none;`;
				toggle.textContent = isExpanded ? 'Collapse \u25B2' : `Show all ${rows.length} models ▼`;
				toggle.onclick = e => {
					e.preventDefault();
					isExpanded = !isExpanded;
					render();
				};
				wrap.appendChild(toggle);
			}
		};
		render();
	}

	private async renderModelsTab(container: HTMLElement, targetDocument: Document): Promise<void> {
		const header = targetDocument.createElement('div');
		header.style.marginBottom = '20px';
		this.setElementHTML(header, `
			<h3 style="margin:0 0 8px 0;font-size:18px;font-weight:600;color:#ffffff;">AI LLM Providers & Credentials</h3>
			<p style="margin:0;font-size:13px;color:#888888;line-height:1.5;">Configure and manage your API keys, custom endpoints, and secure credentials for Any Agent models.</p>
		`);
		container.appendChild(header);

		await this.loadPriceCatalog();
		await this.renderDefaultModelCard(container, targetDocument);
		this.renderPriceDisclaimer(container, targetDocument);

		// Voice & Audio Speech-to-Text Quick Navigation Banner
		const voiceBanner = targetDocument.createElement('div');
		voiceBanner.style.cssText = `
			background: linear-gradient(90deg, rgba(37, 99, 235, 0.12) 0%, rgba(16, 185, 129, 0.08) 100%);
			border: 1px solid rgba(37, 99, 235, 0.3);
			border-radius: 8px;
			padding: 12px 16px;
			margin-bottom: 24px;
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 16px;
		`;
		this.setElementHTML(voiceBanner, `
			<div style="display:flex;align-items:center;gap:12px;">
				<span class="codicon codicon-mic" style="font-size:20px;"></span>
				<div>
					<div style="font-size:13px;font-weight:600;color:#ffffff;margin-bottom:2px;">Voice & Audio Speech-to-Text Models</div>
					<div style="font-size:11.5px;color:#aaaaaa;">Looking to configure speech recognition models for Agent Central voice input? Manage audio transcription here.</div>
				</div>
			</div>
		`);
		const voiceBtn = targetDocument.createElement('button');
		voiceBtn.style.cssText = `
			background: #2563eb;
			color: #ffffff;
			border: none;
			border-radius: 6px;
			padding: 6px 14px;
			font-size: 11.5px;
			font-weight: 600;
			cursor: pointer;
			white-space: nowrap;
			transition: all 0.15s ease;
		`;
		voiceBtn.textContent = 'Voice Models \u203A';
		voiceBtn.onclick = async () => {
			this.activeTab = 'VoiceModels';
			const tabTitleSpan = this.tabTitleSpan;
			if (tabTitleSpan) {
				tabTitleSpan.textContent = this.activeTab;
			}
			this.renderNavFn?.();
			await this.renderContent(container, targetDocument);
		};
		voiceBanner.appendChild(voiceBtn);
		container.appendChild(voiceBanner);

		// Section 2: User Configured Credentials (Secure OS Keychain)
		const userTitle = targetDocument.createElement('h4');
		userTitle.style.cssText = `margin: 0 0 14px 0; font-size: 13.5px; font-weight: 600; color: #ffffff; border-bottom: 1px solid #2a2a2a; padding-bottom: 6px;`;
		userTitle.textContent = 'Secure Custom Credentials (OS Keychain)';
		container.appendChild(userTitle);

		const credentials = await this.agentCredentialService.getCredentials();

		const credsListContainer = targetDocument.createElement('div');
		credsListContainer.style.cssText = `display: flex; flex-direction: column; gap: 12px; margin-bottom: 28px;`;
		container.appendChild(credsListContainer);

		if (credentials.length === 0) {
			const emptyCard = targetDocument.createElement('div');
			emptyCard.style.cssText = `background: #181818; border: 1px dashed #2a2a2a; border-radius: 8px; padding: 24px; text-align: center; color: #666666; font-size: 12.5px;`;
			emptyCard.textContent = 'No custom API credentials configured yet. Save keys securely using keychain storage below.';
			credsListContainer.appendChild(emptyCard);
		} else {
			for (const cred of credentials) {
				const credCard = targetDocument.createElement('div');
				credCard.style.cssText = `
					background: #181818;
					border: 1px solid #2a2a2a;
					border-radius: 8px;
					padding: 16px;
					display: flex;
					flex-direction: column;
					gap: 12px;
					transition: all 0.15s ease;
					opacity: ${cred.isEnabled !== false ? '1' : '0.55'};
				`;

				const topRow = targetDocument.createElement('div');
				topRow.style.cssText = `display: flex; align-items: flex-start; justify-content: space-between;`;

				const leftInfo = targetDocument.createElement('div');
				leftInfo.style.cssText = `display: flex; flex-direction: column; gap: 4px;`;

				const nameRow = targetDocument.createElement('div');
				nameRow.style.cssText = `display: flex; align-items: center; gap: 8px;`;

				const nameSpan = targetDocument.createElement('span');
				nameSpan.style.cssText = `font-size: 13.5px; font-weight: 600; color: #ffffff;`;
				nameSpan.textContent = cred.name;

				const providerBadge = targetDocument.createElement('span');
				providerBadge.style.cssText = `
					font-size: 9px;
					font-weight: 600;
					text-transform: uppercase;
					padding: 1px 5px;
					border-radius: 4px;
					background: #2563eb;
					color: #ffffff;
				`;
				providerBadge.textContent = cred.providerId;

				nameRow.appendChild(nameSpan);
				nameRow.appendChild(providerBadge);

				const statusBadge = targetDocument.createElement('span');
				const status = cred.connectionStatus || 'unverified';
				statusBadge.style.cssText = `
					font-size: 9px;
					font-weight: 600;
					text-transform: uppercase;
					padding: 1px 5px;
					border-radius: 4px;
					margin-left: 6px;
				`;
				if (cred.isEnabled === false) {
					statusBadge.style.background = '#4b5563';
					statusBadge.style.color = '#9ca3af';
					statusBadge.textContent = 'DISABLED';
				} else if (status === 'connected') {
					statusBadge.style.background = '#16a34a';
					statusBadge.style.color = '#ffffff';
					statusBadge.textContent = 'CONNECTED';
				} else if (status === 'error') {
					statusBadge.style.background = '#dc2626';
					statusBadge.style.color = '#ffffff';
					statusBadge.textContent = 'ERROR';
				} else {
					statusBadge.style.background = '#4b5563';
					statusBadge.style.color = '#ffffff';
					statusBadge.textContent = 'UNVERIFIED';
				}
				nameRow.appendChild(statusBadge);

				leftInfo.appendChild(nameRow);

				if (cred.customUrl) {
					const urlRow = targetDocument.createElement('div');
					urlRow.style.cssText = `font-size: 11px; color: #888888;`;
					urlRow.textContent = `Endpoint: ${cred.customUrl}`;
					leftInfo.appendChild(urlRow);
				}

				const keyRow = targetDocument.createElement('div');
				keyRow.style.cssText = `font-size: 11px; color: #555555; font-family: monospace;`;
				keyRow.textContent = '•••••••••••••••••••• (Stored Securely)';
				leftInfo.appendChild(keyRow);

				if (cred.lastVerifiedAt) {
					const verifiedRow = targetDocument.createElement('div');
					verifiedRow.style.cssText = `font-size: 11px; color: #888888;`;
					const dateStr = new Date(cred.lastVerifiedAt).toLocaleString();
					verifiedRow.textContent = `Last verified: ${dateStr}`;
					if (status === 'error' && cred.connectionMessage) {
						verifiedRow.textContent += ` (${cred.connectionMessage})`;
					}
					leftInfo.appendChild(verifiedRow);
				}

				topRow.appendChild(leftInfo);

				const actionsDiv = targetDocument.createElement('div');
				actionsDiv.style.cssText = `display: flex; align-items: center; gap: 8px;`;

				const toggleContainer = targetDocument.createElement('label');
				toggleContainer.style.cssText = `
					display: inline-flex;
					align-items: center;
					gap: 6px;
					font-size: 11px;
					color: #888888;
					cursor: pointer;
					margin-right: 8px;
					user-select: none;
				`;
				const toggleInput = targetDocument.createElement('input');
				toggleInput.type = 'checkbox';
				toggleInput.checked = cred.isEnabled !== false;
				toggleInput.style.cssText = `
					cursor: pointer;
					margin: 0;
					width: 13px;
					height: 13px;
				`;
				toggleInput.onchange = async () => {
					const updated = {
						...cred,
						isEnabled: toggleInput.checked
					};
					await this.agentCredentialService.updateCredential(updated);
					this.notificationService.info(`Credential '${cred.name}' is now ${toggleInput.checked ? 'Enabled' : 'Disabled'}.`);
					await this.renderContent(container, targetDocument);
				};
				const toggleText = targetDocument.createElement('span');
				toggleText.textContent = cred.isEnabled !== false ? 'Enabled' : 'Disabled';
				toggleText.style.color = cred.isEnabled !== false ? '#4ade80' : '#f43f5e';
				toggleText.style.fontWeight = 'bold';

				toggleContainer.appendChild(toggleInput);
				toggleContainer.appendChild(toggleText);
				actionsDiv.appendChild(toggleContainer);

				const refreshBtn = targetDocument.createElement('button');
				refreshBtn.style.cssText = `
					background: rgba(56, 189, 248, 0.1);
					color: #38bdf8;
					border: 1px solid rgba(56, 189, 248, 0.3);
					border-radius: 4px;
					padding: 5px 12px;
					font-size: 11px;
					cursor: pointer;
					transition: all 0.15s ease;
				`;
				refreshBtn.textContent = 'Refresh';
				refreshBtn.onclick = async () => {
					refreshBtn.textContent = 'Refreshing...';
					refreshBtn.disabled = true;
					try {
						await this.agentCredentialService.refreshCredential(cred.id);
						this.notificationService.info(`Credential '${cred.name}' verified successfully!`);
					} catch (err) {
						this.notificationService.error(`Verification failed: ${err.message || err}`);
					}
					await this.renderContent(container, targetDocument);
				};
				actionsDiv.appendChild(refreshBtn);

				const delBtn = targetDocument.createElement('button');
				delBtn.style.cssText = `
					background: #991b1b;
					color: #ffffff;
					border: none;
					border-radius: 4px;
					padding: 5px 12px;
					font-size: 11px;
					cursor: pointer;
					transition: all 0.15s ease;
				`;
				delBtn.textContent = 'Delete';
				delBtn.onmouseenter = () => { delBtn.style.background = '#7f1d1d'; };
				delBtn.onmouseleave = () => { delBtn.style.background = '#991b1b'; };
				delBtn.onclick = async () => {
					if (confirm(`Are you sure you want to delete the API key '${cred.name}'?`)) {
						await this.agentCredentialService.removeCredential(cred.id);
						this.notificationService.info(`Credential '${cred.name}' deleted successfully.`);
						await this.renderContent(container, targetDocument);
					}
				};
				actionsDiv.appendChild(delBtn);
				topRow.appendChild(actionsDiv);

				credCard.appendChild(topRow);

				const modelsBlock = targetDocument.createElement('div');
				modelsBlock.style.cssText = `
					border-top: 1px solid #222;
					padding-top: 10px;
					margin-top: 4px;
				`;
				const modelsLabel = targetDocument.createElement('div');
				modelsLabel.style.cssText = `font-size: 10px; font-weight: bold; text-transform: uppercase; color: #666; margin-bottom: 6px;`;
				modelsLabel.textContent = 'Available Models · estimated prices (USD)';
				modelsBlock.appendChild(modelsLabel);

				const modelsContainer = targetDocument.createElement('div');
				modelsContainer.style.cssText = `display: flex; flex-wrap: wrap; gap: 6px;`;

				const cached = cred.cachedModels || [];
				if (cached.length === 0) {
					const noModels = targetDocument.createElement('div');
					noModels.style.cssText = `font-size: 11.5px; color: #888888; font-style: italic;`;
					noModels.textContent = status === 'unverified' ? 'Not verified yet. Click Refresh to query models.' : 'No models retrieved from provider.';
					modelsContainer.appendChild(noModels);
				} else {
					modelsContainer.style.display = 'block';
					this.renderCredentialModelsTable(modelsContainer, cred, cached, container, targetDocument);
				}
				modelsBlock.appendChild(modelsContainer);
				credCard.appendChild(modelsBlock);

				credsListContainer.appendChild(credCard);
			}
		}

		// Section 3: Add New API Key / Token Form
		const addTitle = targetDocument.createElement('h4');
		addTitle.style.cssText = `margin: 0 0 14px 0; font-size: 13.5px; font-weight: 600; color: #ffffff; border-bottom: 1px solid #2a2a2a; padding-bottom: 6px;`;
		addTitle.textContent = 'Configure New API Credential';
		container.appendChild(addTitle);

		const formCard = targetDocument.createElement('div');
		formCard.style.cssText = `
			background: #181818;
			border: 1px solid #2a2a2a;
			border-radius: 8px;
			padding: 20px;
			display: flex;
			flex-direction: column;
			gap: 12px;
		`;
		container.appendChild(formCard);

		const formLabelStyle = `display: block; font-size: 10px; font-weight: 600; text-transform: uppercase; color: #888888; margin-bottom: 5px;`;
		const formInputStyle = `width: 100%; padding: 8px 12px; font-size: 12px; background: #121212; border: 1px solid #2a2a2a; border-radius: 6px; color: #ffffff; outline: none; box-sizing: border-box;`;

		// Title Field
		const nameGroup = targetDocument.createElement('div');
		const nameLabel = targetDocument.createElement('label');
		nameLabel.style.cssText = formLabelStyle;
		nameLabel.textContent = 'Credential Custom Title:';
		const nameInput = targetDocument.createElement('input');
		nameInput.style.cssText = formInputStyle;
		nameInput.placeholder = 'e.g. Gemini Pro Production, Anthropic Team Key';
		const nameHelp = targetDocument.createElement('div');
		nameHelp.style.cssText = `font-size: 11px; color: #888888; margin-top: 4px; line-height: 1.4;`;
		nameHelp.textContent = 'Your own label for this key, used to tell saved credentials apart. It is shown in the credential list and in the provider dropdown of prompt nodes. Optional.';
		nameGroup.appendChild(nameLabel);
		nameGroup.appendChild(nameInput);
		nameGroup.appendChild(nameHelp);
		formCard.appendChild(nameGroup);

		// Provider Selector
		const provGroup = targetDocument.createElement('div');
		const provLabel = targetDocument.createElement('label');
		provLabel.style.cssText = formLabelStyle;
		provLabel.textContent = 'Model Provider:';
		const provSelect = targetDocument.createElement('select');
		provSelect.style.cssText = formInputStyle + '; cursor: pointer;';
		this.setElementHTML(provSelect, `
			<option value="gemini">Google Gemini</option>
			<option value="openai">OpenAI</option>
			<option value="anthropic">Anthropic Claude</option>
			<option value="aliyun">Alibaba Cloud Model Studio (Qwen, DeepSeek, Kimi, GLM)</option>
			<option value="custom-openai">Custom / Other Endpoint (OpenAI/Compatible)</option>
		`);
		provGroup.appendChild(provLabel);
		provGroup.appendChild(provSelect);
		formCard.appendChild(provGroup);

		const customEndpointGroup = targetDocument.createElement('div');
		customEndpointGroup.style.display = 'none';
		const endpointLabel = targetDocument.createElement('label');
		endpointLabel.style.cssText = formLabelStyle;
		endpointLabel.textContent = 'Custom Endpoint Base URL:';
		const endpointInput = targetDocument.createElement('input');
		endpointInput.style.cssText = formInputStyle;
		endpointInput.placeholder = 'e.g. https://api.deepseek.com/v1, http://localhost:11434/v1';

		const endpointHelp = targetDocument.createElement('div');
		endpointHelp.style.cssText = `font-size: 11px; color: #888888; margin-top: 4px; line-height: 1.4;`;
		endpointHelp.textContent = 'For DeepSeek, use: https://api.deepseek.com/v1. For SiliconFlow, use: https://api.siliconflow.cn/v1. For local Ollama, use: http://localhost:11434/v1';

		customEndpointGroup.appendChild(endpointLabel);
		customEndpointGroup.appendChild(endpointInput);
		customEndpointGroup.appendChild(endpointHelp);
		formCard.appendChild(customEndpointGroup);

		const customEndpointHelpText = endpointHelp.textContent;
		const aliyunRegionUrls = ALIYUN_MODEL_STUDIO_REGIONS.map(r => r.url);
		provSelect.onchange = () => {
			if (provSelect.value === ALIYUN_PROVIDER_ID) {
				// Same OpenAI-compatible form, pre-filled with the region endpoint (a key only works in its own region)
				customEndpointGroup.style.display = 'block';
				endpointLabel.textContent = 'Region Endpoint Base URL:';
				if (!endpointInput.value.trim()) {
					endpointInput.value = ALIYUN_MODEL_STUDIO_REGIONS[0].url;
				}
				endpointHelp.textContent = 'Use the endpoint of the region where the API key was created. ' + ALIYUN_MODEL_STUDIO_REGIONS.map(r => `${r.label}: ${r.url}`).join(' · ');
			} else if (provSelect.value === 'custom-openai') {
				customEndpointGroup.style.display = 'block';
				endpointLabel.textContent = 'Custom Endpoint Base URL:';
				if (aliyunRegionUrls.includes(endpointInput.value.trim())) {
					endpointInput.value = '';
				}
				endpointHelp.textContent = customEndpointHelpText;
			} else {
				customEndpointGroup.style.display = 'none';
			}
		};

		// API Key Field
		const keyGroup = targetDocument.createElement('div');
		const keyLabel = targetDocument.createElement('label');
		keyLabel.style.cssText = formLabelStyle;
		keyLabel.textContent = 'API Key / Token String:';

		const inputWrapper = targetDocument.createElement('div');
		inputWrapper.style.cssText = 'position: relative; display: flex; align-items: center; width: 100%;';

		const keyInput = targetDocument.createElement('input');
		keyInput.style.cssText = formInputStyle + '; padding-right: 40px;';
		keyInput.type = 'password';
		keyInput.placeholder = 'Paste key value here...';

		const toggleBtn = targetDocument.createElement('button');
		toggleBtn.type = 'button';
		toggleBtn.style.cssText = 'position: absolute; right: 10px; background: none; border: none; color: #888888; cursor: pointer; font-size: 14px; outline: none; padding: 4px; display: flex; align-items: center; justify-content: center;';
		this.setElementHTML(toggleBtn, '<span class="codicon codicon-eye"></span>');

		toggleBtn.onclick = () => {
			if (keyInput.type === 'password') {
				keyInput.type = 'text';
				this.setElementHTML(toggleBtn, '<span class="codicon codicon-eye-closed"></span>');
			} else {
				keyInput.type = 'password';
				this.setElementHTML(toggleBtn, '<span class="codicon codicon-eye"></span>');
			}
		};

		inputWrapper.appendChild(keyInput);
		inputWrapper.appendChild(toggleBtn);

		keyGroup.appendChild(keyLabel);
		keyGroup.appendChild(inputWrapper);
		formCard.appendChild(keyGroup);
		let fetchedModelsList: string[] = [];

		// Fetch Models & Default Model Group
		const fetchModelsGroup = targetDocument.createElement('div');
		fetchModelsGroup.style.cssText = 'display: flex; flex-direction: column; gap: 8px; margin-top: 4px;';
		formCard.appendChild(fetchModelsGroup);

		// Default Model Label & Dropdown
		const modelSelectLabel = targetDocument.createElement('label');
		modelSelectLabel.style.cssText = formLabelStyle;
		modelSelectLabel.textContent = 'Default / Test Model:';

		const modelSelectWrapper = targetDocument.createElement('div');
		modelSelectWrapper.style.cssText = 'display: flex; gap: 10px; align-items: center; width: 100%;';

		const testModelSelect = targetDocument.createElement('select');
		testModelSelect.style.cssText = formInputStyle + '; flex: 1; cursor: pointer;';

		const updateTestModelDefaults = () => {
			testModelSelect.textContent = '';
			const prov = provSelect.value;
			const matchingCreds = credentials.filter(c => c.providerId === prov && Array.isArray(c.cachedModels) && c.cachedModels.length > 0);
			const cachedList: string[] = [];
			for (const c of matchingCreds) {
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
					{ value: 'gemini-2.0-flash', label: 'gemini-2.0-flash' },
					{ value: 'gemini-1.5-pro', label: 'gemini-1.5-pro' },
					{ value: 'gemini-1.5-flash', label: 'gemini-1.5-flash' }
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
				const optionEl = targetDocument.createElement('option');
				optionEl.value = opt.value;
				optionEl.textContent = opt.label;
				testModelSelect.appendChild(optionEl);
			}
		};
		updateTestModelDefaults();
		provSelect.addEventListener('change', updateTestModelDefaults);

		const fetchBtn = targetDocument.createElement('button');
		fetchBtn.type = 'button';
		fetchBtn.style.cssText = `
			background: rgba(34, 197, 94, 0.1);
			color: #4ade80;
			border: 1px solid rgba(34, 197, 94, 0.3);
			border-radius: 6px;
			padding: 7px 14px;
			font-size: 11px;
			font-weight: 600;
			cursor: pointer;
			white-space: nowrap;
			transition: all 0.1s ease;
		`;
		fetchBtn.textContent = 'Fetch Models';
		fetchBtn.onmouseenter = () => { fetchBtn.style.background = 'rgba(34, 197, 94, 0.2)'; };
		fetchBtn.onmouseleave = () => { fetchBtn.style.background = 'rgba(34, 197, 94, 0.1)'; };

		modelSelectWrapper.appendChild(testModelSelect);
		modelSelectWrapper.appendChild(fetchBtn);
		fetchModelsGroup.appendChild(modelSelectLabel);
		fetchModelsGroup.appendChild(modelSelectWrapper);

		// Button Row
		const btnRow = targetDocument.createElement('div');
		btnRow.style.cssText = `display: flex; align-items: center; justify-content: flex-end; gap: 12px; margin-top: 6px;`;
		formCard.appendChild(btnRow);

		// Test connection alerts
		const testResultContainer = targetDocument.createElement('div');
		testResultContainer.style.cssText = 'display: none; position: relative; width: 100%; margin-top: 10px;';
		formCard.appendChild(testResultContainer);

		const testResultBox = targetDocument.createElement('div');
		testResultBox.style.cssText = `font-size: 11.5px; padding: 10px 14px; padding-right: 60px; border-radius: 6px; line-height: 1.4; word-break: break-all; font-family: monospace; width: 100%; box-sizing: border-box; white-space: pre-wrap; user-select: text; -webkit-user-select: text;`;
		testResultContainer.appendChild(testResultBox);

		const copyBtn = targetDocument.createElement('button');
		copyBtn.style.cssText = 'position: absolute; right: 10px; top: 10px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); border-radius: 4px; color: #cccccc; cursor: pointer; font-size: 11px; padding: 4px 8px; font-weight: 500; outline: none; transition: all 0.1s ease;';
		copyBtn.textContent = 'Copy';
		copyBtn.onmouseenter = () => { copyBtn.style.background = 'rgba(255,255,255,0.15)'; };
		copyBtn.onmouseleave = () => { copyBtn.style.background = 'rgba(255,255,255,0.08)'; };

		let textToCopy = '';
		copyBtn.onclick = () => {
			this.clipboardService.writeText(textToCopy).then(() => {
				copyBtn.textContent = 'Copied!';
				setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000);
			}).catch(err => {
				console.error('Failed to copy text:', err);
			});
		};
		testResultContainer.appendChild(copyBtn);

		const testSpinner = targetDocument.createElement('span');
		testSpinner.style.cssText = `font-size:12px; color:#888888; display:none; margin-right:auto;`;
		testSpinner.textContent = 'Connecting to model API...';
		btnRow.appendChild(testSpinner);

		// Fetch Button click handler
		fetchBtn.onclick = async () => {
			testResultContainer.style.display = 'none';
			testResultBox.textContent = '';
			testSpinner.style.display = 'inline';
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
						testResultContainer.style.display = 'block';
						testResultBox.style.background = 'rgba(244, 63, 94, 0.1)';
						testResultBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
						testResultBox.style.color = '#f43f5e';
						testResultBox.textContent = 'Please enter a custom endpoint URL to fetch models.';
						textToCopy = testResultBox.textContent;
						return;
					}
					customUrlVal = endpointVal;
				}

				if (!apiKeyVal) {
					testSpinner.style.display = 'none';
					fetchBtn.disabled = false;
					testResultContainer.style.display = 'block';
					testResultBox.style.background = 'rgba(244, 63, 94, 0.1)';
					testResultBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
					testResultBox.style.color = '#f43f5e';
					testResultBox.textContent = 'Please enter an API Key to fetch models.';
					textToCopy = testResultBox.textContent;
					return;
				}

				const models = await this.agentCredentialService.fetchModels(providerVal, apiKeyVal, customUrlVal);
				testSpinner.style.display = 'none';
				fetchBtn.disabled = false;

				if (models && models.length > 0) {
					fetchedModelsList = models;
					testModelSelect.textContent = '';
					for (const m of models) {
						const opt = targetDocument.createElement('option');
						opt.value = m;
						opt.textContent = m;
						testModelSelect.appendChild(opt);
					}

					testResultContainer.style.display = 'block';
					testResultBox.style.background = 'rgba(34, 197, 94, 0.1)';
					testResultBox.style.border = '1px solid rgba(34, 197, 94, 0.3)';
					testResultBox.style.color = '#4ade80';
					testResultBox.textContent = `✓ Model list retrieved successfully! Found ${models.length} models.`;
				} else {
					testResultContainer.style.display = 'block';
					testResultBox.style.background = 'rgba(244, 63, 94, 0.1)';
					testResultBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
					testResultBox.style.color = '#f43f5e';
					testResultBox.textContent = `\u2717 Failed to retrieve models: No models returned by the endpoint.`;
				}
				textToCopy = testResultBox.textContent;
			} catch (err) {
				testSpinner.style.display = 'none';
				fetchBtn.disabled = false;
				testResultContainer.style.display = 'block';
				testResultBox.style.background = 'rgba(244, 63, 94, 0.1)';
				testResultBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
				testResultBox.style.color = '#f43f5e';
				testResultBox.textContent = `\u2717 Error fetching models: ${err.message || err}`;
				textToCopy = testResultBox.textContent;
			}
		};

		const testBtn = targetDocument.createElement('button');
		testBtn.style.cssText = `
			background: rgba(56, 189, 248, 0.1);
			color: #38bdf8;
			border: 1px solid rgba(56, 189, 248, 0.3);
			border-radius: 6px;
			padding: 7px 14px;
			font-size: 12px;
			font-weight: 600;
			cursor: pointer;
		`;
		testBtn.textContent = 'Test API';
		testBtn.onclick = async () => {
			testResultContainer.style.display = 'none';
			testResultBox.textContent = '';
			testSpinner.style.display = 'inline';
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
						testResultContainer.style.display = 'block';
						testResultBox.style.background = 'rgba(244, 63, 94, 0.1)';
						testResultBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
						testResultBox.style.color = '#f43f5e';
						testResultBox.textContent = 'Please enter a custom endpoint URL to test.';
						textToCopy = testResultBox.textContent;
						return;
					}
					customUrlVal = endpointVal;
				}

				if (!apiKeyVal) {
					testSpinner.style.display = 'none';
					testBtn.disabled = false;
					testResultContainer.style.display = 'block';
					testResultBox.style.background = 'rgba(244, 63, 94, 0.1)';
					testResultBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
					testResultBox.style.color = '#f43f5e';
					testResultBox.textContent = 'Please enter an API Key to test connection.';
					textToCopy = testResultBox.textContent;
					return;
				}

				testSpinner.textContent = `Testing connection with model: ${selectedModel}...`;

				// Perform test connection
				const res = await this.agentCredentialService.testConnection(providerVal, apiKeyVal, selectedModel, customUrlVal);
				testSpinner.style.display = 'none';
				testBtn.disabled = false;
				testResultContainer.style.display = 'block';

				if (res.success) {
					testResultBox.style.background = 'rgba(34, 197, 94, 0.1)';
					testResultBox.style.border = '1px solid rgba(34, 197, 94, 0.3)';
					testResultBox.style.color = '#4ade80';
					testResultBox.textContent = `✓ Connection Successful!\n\nVerified with model: ${selectedModel}\nResponse:\n${res.message}`;
				} else {
					testResultBox.style.background = 'rgba(244, 63, 94, 0.1)';
					testResultBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
					testResultBox.style.color = '#f43f5e';
					testResultBox.textContent = `\u2717 Connection Failed using model ${selectedModel}:\n${res.message}`;
				}
				textToCopy = testResultBox.textContent;
			} catch (err) {
				testSpinner.style.display = 'none';
				testBtn.disabled = false;
				testResultContainer.style.display = 'block';
				testResultBox.style.background = 'rgba(244, 63, 94, 0.1)';
				testResultBox.style.border = '1px solid rgba(244, 63, 94, 0.3)';
				testResultBox.style.color = '#f43f5e';
				testResultBox.textContent = `\u2717 Error running connection test: ${err.message || err}`;
				textToCopy = testResultBox.textContent;
			}
		};
		btnRow.appendChild(testBtn);

		const saveBtn = targetDocument.createElement('button');
		saveBtn.style.cssText = `
			background: #2563eb;
			color: #ffffff;
			border: none;
			border-radius: 6px;
			padding: 7px 18px;
			font-size: 12px;
			font-weight: 600;
			cursor: pointer;
		`;
		saveBtn.textContent = 'Save Credential';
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

			if (fetchedModelsList.length > 0) {
				const updatedCred = {
					...createdCred,
					cachedModels: fetchedModelsList,
					connectionStatus: 'connected' as const,
					connectionMessage: `Connected successfully (retrieved model: ${testModelSelect.value})`,
					lastVerifiedAt: Date.now()
				};
				await this.agentCredentialService.updateCredential(updatedCred);
			}

			this.notificationService.info(`Credential '${finalName}' saved securely!`);
			await this.renderContent(container, targetDocument);
		};
		btnRow.appendChild(saveBtn);
	}

	private async renderVoiceModelsTab(container: HTMLElement, targetDocument: Document): Promise<void> {
		const header = targetDocument.createElement('div');
		header.style.marginBottom = '24px';
		this.setElementHTML(header, `
			<h3 style="margin:0 0 8px 0;font-size:18px;font-weight:600;color:#ffffff;display:flex;align-items:center;gap:8px;">
				<span class="codicon codicon-mic"></span> Voice & Audio Input Models
			</h3>
			<p style="margin:0;font-size:13px;color:#888888;line-height:1.5;">Configure Speech-to-Text (STT) models for Agent Central voice input. Spoken audio is recorded and transcribed into prompt text using your active default model.</p>
		`);
		container.appendChild(header);

		const activeModel = await this.voiceModelService.getActiveVoiceModel();
		const allModels = await this.voiceModelService.getVoiceModels();
		const credentials = await this.agentCredentialService.getCredentials();

		// Section 1: Active Default STT Model Card
		const activeSecTitle = targetDocument.createElement('h4');
		activeSecTitle.style.cssText = `margin: 0 0 14px 0; font-size: 13.5px; font-weight: 600; color: #ffffff; border-bottom: 1px solid #2a2a2a; padding-bottom: 6px;`;
		activeSecTitle.textContent = 'Active Default Model (Used by Agent Central)';
		container.appendChild(activeSecTitle);

		const activeCard = targetDocument.createElement('div');
		activeCard.style.cssText = `
			background: linear-gradient(135deg, rgba(37, 99, 235, 0.08) 0%, rgba(16, 185, 129, 0.05) 100%);
			border: 1px solid #2563eb;
			border-radius: 8px;
			padding: 16px 20px;
			margin-bottom: 28px;
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 16px;
		`;
		container.appendChild(activeCard);

		const activeLeft = targetDocument.createElement('div');
		activeLeft.style.cssText = `display: flex; flex-direction: column; gap: 4px;`;
		const activeNameRow = targetDocument.createElement('div');
		activeNameRow.style.cssText = `display: flex; align-items: center; gap: 10px;`;

		const activeNameSpan = targetDocument.createElement('span');
		activeNameSpan.style.cssText = `font-size: 14.5px; font-weight: 600; color: #ffffff;`;
		activeNameSpan.textContent = activeModel ? activeModel.name : 'None Selected';
		activeNameRow.appendChild(activeNameSpan);

		const activeBadge = targetDocument.createElement('span');
		activeBadge.style.cssText = `font-size: 10.5px; font-weight: 600; color: #22c55e; border: 1px solid #22c55e; background: rgba(34, 197, 94, 0.1); padding: 2px 8px; border-radius: 12px;`;
		activeBadge.textContent = 'ACTIVE IN AGENT CENTRAL';
		activeNameRow.appendChild(activeBadge);

		activeLeft.appendChild(activeNameRow);

		const activeDescSpan = targetDocument.createElement('span');
		activeDescSpan.style.cssText = `font-size: 12px; color: #999999;`;
		if (activeModel) {
			const provUpper = activeModel.provider === 'gemini' ? 'Google Gemini' : (activeModel.provider === 'openai' ? 'OpenAI' : (activeModel.provider === 'aliyun' ? 'Alibaba Cloud Model Studio' : 'Custom Endpoint'));
			activeDescSpan.textContent = `Provider: ${provUpper} | Model ID: ${activeModel.modelId} | ${activeModel.connectionMessage || 'Ready for speech transcription'}`;
		} else {
			activeDescSpan.textContent = 'No voice model selected. Please choose or add a model below.';
		}
		activeLeft.appendChild(activeDescSpan);
		activeCard.appendChild(activeLeft);

		if (activeModel) {
			const activeTestBtn = targetDocument.createElement('button');
			activeTestBtn.style.cssText = `
				background: linear-gradient(135deg, #2563eb, #1d4ed8);
				color: #ffffff;
				border: 1px solid rgba(59, 130, 246, 0.5);
				border-radius: 6px;
				padding: 7px 16px;
				font-size: 11.5px;
				font-weight: 600;
				cursor: pointer;
				white-space: nowrap;
				box-shadow: 0 2px 8px rgba(37, 99, 235, 0.3);
				transition: all 0.15s ease;
			`;
			activeTestBtn.onmouseenter = () => {
				activeTestBtn.style.background = 'linear-gradient(135deg, #3b82f6, #2563eb)';
				activeTestBtn.style.boxShadow = '0 4px 14px rgba(37, 99, 235, 0.45)';
				activeTestBtn.style.transform = 'translateY(-1px)';
			};
			activeTestBtn.onmouseleave = () => {
				activeTestBtn.style.background = 'linear-gradient(135deg, #2563eb, #1d4ed8)';
				activeTestBtn.style.boxShadow = '0 2px 8px rgba(37, 99, 235, 0.3)';
				activeTestBtn.style.transform = 'translateY(0)';
			};
			activeTestBtn.textContent = 'Test Active Model';
			activeTestBtn.onclick = async () => {
				activeTestBtn.disabled = true;
				activeTestBtn.textContent = 'Testing...';
				const res = await this.voiceModelService.testVoiceModel(activeModel);
				activeTestBtn.disabled = false;
				activeTestBtn.textContent = 'Test Active Model';
				if (res.success) {
					this.notificationService.info(`[Voice Model Test] ${res.message}`);
				} else {
					this.notificationService.error(`[Voice Model Test] ${res.message}`);
				}
				await this.renderContent(container, targetDocument);
			};
			activeCard.appendChild(activeTestBtn);
		}

		// Section 2: Configured Voice Models
		const listHeaderRow = targetDocument.createElement('div');
		listHeaderRow.style.cssText = `display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; border-bottom: 1px solid #2a2a2a; padding-bottom: 6px;`;

		const listTitle = targetDocument.createElement('h4');
		listTitle.style.cssText = `margin: 0; font-size: 13.5px; font-weight: 600; color: #ffffff;`;
		listTitle.textContent = 'Available Voice & Audio Models';
		listHeaderRow.appendChild(listTitle);

		const addModelToggleBtn = targetDocument.createElement('button');
		addModelToggleBtn.style.cssText = `
			background: linear-gradient(135deg, #2563eb, #1d4ed8);
			color: #ffffff;
			border: 1px solid rgba(59, 130, 246, 0.5);
			border-radius: 6px;
			padding: 5px 14px;
			font-size: 11.5px;
			font-weight: 600;
			cursor: pointer;
			display: flex;
			align-items: center;
			gap: 4px;
			box-shadow: 0 2px 8px rgba(37, 99, 235, 0.3);
			transition: all 0.15s ease;
		`;
		addModelToggleBtn.onmouseenter = () => {
			addModelToggleBtn.style.background = 'linear-gradient(135deg, #3b82f6, #2563eb)';
			addModelToggleBtn.style.boxShadow = '0 4px 14px rgba(37, 99, 235, 0.45)';
			addModelToggleBtn.style.transform = 'translateY(-1px)';
		};
		addModelToggleBtn.onmouseleave = () => {
			addModelToggleBtn.style.background = 'linear-gradient(135deg, #2563eb, #1d4ed8)';
			addModelToggleBtn.style.boxShadow = '0 2px 8px rgba(37, 99, 235, 0.3)';
			addModelToggleBtn.style.transform = 'translateY(0)';
		};
		addModelToggleBtn.textContent = '+ Add Voice Model';
		listHeaderRow.appendChild(addModelToggleBtn);
		container.appendChild(listHeaderRow);

		// Models List Container
		const modelsListContainer = targetDocument.createElement('div');
		modelsListContainer.style.cssText = `display: flex; flex-direction: column; gap: 12px; margin-bottom: 28px;`;
		container.appendChild(modelsListContainer);

		// Default model first, the rest in the order they were added
		const orderedModels = [...allModels].sort((a, b) => Number(b.id === activeModel?.id) - Number(a.id === activeModel?.id));
		for (const model of orderedModels) {
			const isCurrentActive = activeModel?.id === model.id;
			const card = targetDocument.createElement('div');
			card.style.cssText = `
				background: #181818;
				border: 1px solid ${isCurrentActive ? '#2563eb' : '#2a2a2a'};
				border-radius: 8px;
				padding: 14px 16px;
				display: flex;
				align-items: center;
				justify-content: space-between;
				gap: 12px;
			`;

			const infoCol = targetDocument.createElement('div');
			infoCol.style.cssText = `display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: 0;`;

			const titleRow = targetDocument.createElement('div');
			titleRow.style.cssText = `display: flex; align-items: center; gap: 8px;`;

			const modelName = targetDocument.createElement('span');
			modelName.style.cssText = `font-size: 13.5px; font-weight: 600; color: #ffffff;`;
			modelName.textContent = model.name;
			titleRow.appendChild(modelName);

			// Provider Badge
			const provBadge = targetDocument.createElement('span');
			provBadge.style.cssText = `
				font-size: 10px;
				font-weight: 600;
				padding: 1px 6px;
				border-radius: 4px;
				background: rgba(148, 163, 184, 0.12);
				color: #cbd5e1;
				border: 1px solid rgba(148, 163, 184, 0.3);
			`;
			provBadge.textContent = model.provider.toUpperCase();
			titleRow.appendChild(provBadge);

			if (model.isBuiltIn) {
				const builtInBadge = targetDocument.createElement('span');
				builtInBadge.style.cssText = `font-size: 10px; font-weight: 500; color: #94a3b8; background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.12); padding: 1px 6px; border-radius: 4px;`;
				builtInBadge.textContent = 'Built-in';
				titleRow.appendChild(builtInBadge);
			}

			if (isCurrentActive) {
				const activeFlag = targetDocument.createElement('span');
				activeFlag.style.cssText = `font-size: 10px; font-weight: 600; color: #22c55e; background: rgba(34, 197, 94, 0.1); border: 1px solid rgba(34, 197, 94, 0.4); padding: 1px 8px; border-radius: 12px;`;
				activeFlag.textContent = 'DEFAULT';
				titleRow.appendChild(activeFlag);
			}

			infoCol.appendChild(titleRow);

			const metaRow = targetDocument.createElement('div');
			metaRow.style.cssText = `font-size: 11.5px; color: #777777; display: flex; align-items: center; flex-wrap: wrap; column-gap: 12px; row-gap: 2px; white-space: nowrap;`;

			const modelIdSpan = targetDocument.createElement('span');
			modelIdSpan.textContent = `Model ID: ${model.modelId}`;
			metaRow.appendChild(modelIdSpan);

			let keyLabelText = 'Key: Auto-detect from AI LLM Providers';
			let keyLabelColor = '#777777';

			if (model.credentialId) {
				const matched = credentials.find(c => c.id === model.credentialId);
				keyLabelText = `Key: Linked to ${matched ? matched.name : 'Credential'}`;
				keyLabelColor = '#94a3b8';
			} else if (model.apiKey) {
				keyLabelText = 'Key: Dedicated Key Configured';
				keyLabelColor = '#4ade80';
			} else {
				const hasMatching = credentials.some(c =>
					(c.providerId === model.provider || (model.provider === 'gemini' && c.providerId === 'google')) && c.isEnabled !== false
				);
				if (hasMatching) {
					keyLabelText = 'Key: Auto-detect (Found in AI LLM Providers)';
					keyLabelColor = '#94a3b8';
				} else {
					keyLabelText = 'Key: Not Configured';
					keyLabelColor = '#fbbf24';
				}
			}

			const keySpan = targetDocument.createElement('span');
			keySpan.style.color = keyLabelColor;
			keySpan.textContent = keyLabelText;
			metaRow.appendChild(keySpan);

			if (model.connectionStatus === 'connected') {
				const statusSpan = targetDocument.createElement('span');
				statusSpan.style.color = '#22c55e';
				statusSpan.textContent = '✓ Verified';
				metaRow.appendChild(statusSpan);
			} else if (model.connectionStatus === 'error') {
				const statusSpan = targetDocument.createElement('span');
				statusSpan.style.color = '#f43f5e';
				statusSpan.style.cursor = 'pointer';
				const isNoKey = model.connectionMessage?.includes('No API key') || model.connectionMessage?.includes('No API Key');
				statusSpan.textContent = isNoKey ? '\u2717 No API Key (Click to Add)' : '\u2717 Connection Error';
				statusSpan.title = model.connectionMessage || 'Connection error. Click to enter or update the API key.';
				statusSpan.onclick = () => openEditModal(model);
				metaRow.appendChild(statusSpan);
			}

			infoCol.appendChild(metaRow);
			card.appendChild(infoCol);

			// Action Buttons
			const actionsRow = targetDocument.createElement('div');
			actionsRow.style.cssText = `display: flex; align-items: center; gap: 8px; flex-shrink: 0; white-space: nowrap;`;

			if (!isCurrentActive) {
				const setDefaultBtn = targetDocument.createElement('button');
				setDefaultBtn.style.cssText = `
					background: rgba(255, 255, 255, 0.06);
					color: #e2e8f0;
					border: 1px solid rgba(255, 255, 255, 0.16);
					border-radius: 6px;
					padding: 5px 12px;
					font-size: 11px;
					font-weight: 500;
					cursor: pointer;
					transition: all 0.15s ease;
				`;
				setDefaultBtn.onmouseenter = () => {
					setDefaultBtn.style.background = 'rgba(255, 255, 255, 0.12)';
					setDefaultBtn.style.borderColor = 'rgba(255, 255, 255, 0.3)';
					setDefaultBtn.style.color = '#ffffff';
				};
				setDefaultBtn.onmouseleave = () => {
					setDefaultBtn.style.background = 'rgba(255, 255, 255, 0.06)';
					setDefaultBtn.style.borderColor = 'rgba(255, 255, 255, 0.16)';
					setDefaultBtn.style.color = '#e2e8f0';
				};
				setDefaultBtn.textContent = 'Set as Default';
				setDefaultBtn.onclick = async () => {
					await this.voiceModelService.setActiveVoiceModel(model.id);
					this.notificationService.info(`Default voice model set to: ${model.name}`);
					await this.renderContent(container, targetDocument);
				};
				actionsRow.appendChild(setDefaultBtn);
			}

			const testBtn = targetDocument.createElement('button');
			testBtn.style.cssText = `
				background: rgba(56, 189, 248, 0.12);
				color: #38bdf8;
				border: 1px solid rgba(56, 189, 248, 0.35);
				border-radius: 6px;
				padding: 5px 14px;
				font-size: 11px;
				font-weight: 600;
				cursor: pointer;
				transition: all 0.15s ease;
			`;
			testBtn.onmouseenter = () => {
				testBtn.style.background = 'rgba(56, 189, 248, 0.22)';
				testBtn.style.borderColor = 'rgba(56, 189, 248, 0.6)';
				testBtn.style.color = '#ffffff';
				testBtn.style.boxShadow = '0 0 10px rgba(56, 189, 248, 0.25)';
			};
			testBtn.onmouseleave = () => {
				testBtn.style.background = 'rgba(56, 189, 248, 0.12)';
				testBtn.style.borderColor = 'rgba(56, 189, 248, 0.35)';
				testBtn.style.color = '#38bdf8';
				testBtn.style.boxShadow = 'none';
			};
			testBtn.textContent = 'Test';
			testBtn.onclick = async () => {
				testBtn.disabled = true;
				testBtn.textContent = 'Testing...';
				const res = await this.voiceModelService.testVoiceModel(model);
				testBtn.disabled = false;
				testBtn.textContent = 'Test';
				if (res.success) {
					this.notificationService.info(`[${model.name}] ${res.message}`);
				} else {
					this.notificationService.error(`[${model.name}] ${res.message}`);
				}
				await this.renderContent(container, targetDocument);
			};
			actionsRow.appendChild(testBtn);

			{
				const delBtn = targetDocument.createElement('button');
				delBtn.style.cssText = `
					background: rgba(244, 63, 94, 0.1);
					color: #f87171;
					border: 1px solid rgba(244, 63, 94, 0.3);
					border-radius: 6px;
					padding: 5px 12px;
					font-size: 11px;
					font-weight: 500;
					cursor: pointer;
					transition: all 0.15s ease;
				`;
				delBtn.onmouseenter = () => {
					delBtn.style.background = 'rgba(244, 63, 94, 0.2)';
					delBtn.style.borderColor = 'rgba(244, 63, 94, 0.5)';
					delBtn.style.color = '#ffffff';
					delBtn.style.boxShadow = '0 0 10px rgba(244, 63, 94, 0.2)';
				};
				delBtn.onmouseleave = () => {
					delBtn.style.background = 'rgba(244, 63, 94, 0.1)';
					delBtn.style.borderColor = 'rgba(244, 63, 94, 0.3)';
					delBtn.style.color = '#f87171';
					delBtn.style.boxShadow = 'none';
				};
				delBtn.textContent = 'Delete';
				delBtn.title = model.isBuiltIn ? 'Remove this built-in model. You can add it back with "+ Add Voice Model".' : 'Remove this voice model.';
				delBtn.onclick = async () => {
					const { confirmed } = await this.dialogService.confirm({
						message: `Delete voice model '${model.name}'?`,
						detail: model.isBuiltIn ? 'This built-in model will stay removed after restart. You can add it back with "+ Add Voice Model".' : undefined,
						primaryButton: 'Delete'
					});
					if (!confirmed) {
						return;
					}
					await this.voiceModelService.removeVoiceModel(model.id);
					this.notificationService.info(`Removed voice model '${model.name}'.`);
					await this.renderContent(container, targetDocument);
				};
				actionsRow.appendChild(delBtn);
			}

			card.appendChild(actionsRow);
			modelsListContainer.appendChild(card);
		}

		// Edit Voice Model Modal Helper
		const openEditModal = (model: IVoiceModel) => {
			const editOverlay = targetDocument.createElement('div');
			editOverlay.style.cssText = `
				position: fixed;
				inset: 0;
				background: rgba(0, 0, 0, 0.75);
				backdrop-filter: blur(4px);
				z-index: 999999;
				display: flex;
				align-items: center;
				justify-content: center;
			`;

			const modalBox = targetDocument.createElement('div');
			modalBox.style.cssText = `
				width: 520px;
				background: #1c1c1c;
				border: 1px solid #333333;
				border-radius: 10px;
				padding: 24px;
				display: flex;
				flex-direction: column;
				gap: 16px;
				box-shadow: 0 16px 36px rgba(0, 0, 0, 0.6);
			`;
			editOverlay.appendChild(modalBox);

			const modalHeader = targetDocument.createElement('div');
			modalHeader.style.cssText = `display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #2a2a2a; padding-bottom: 12px;`;
			modalHeader.innerHTML = `
				<div>
					<h3 style="margin:0; font-size:16px; font-weight:600; color:#ffffff;">Configure Voice Model</h3>
					<div style="font-size:12px; color:#888888; margin-top:2px;">${model.name}</div>
				</div>
			`;
			const closeBtn = targetDocument.createElement('button');
			closeBtn.style.cssText = `background:none; border:none; color:#888888; font-size:18px; cursor:pointer;`;
			closeBtn.textContent = '\u2715';
			closeBtn.onclick = () => editOverlay.remove();
			modalHeader.appendChild(closeBtn);
			modalBox.appendChild(modalHeader);

			// Field: Display Name
			const nameGrp = targetDocument.createElement('div');
			nameGrp.innerHTML = `<label style="display:block; font-size:11px; font-weight:600; text-transform:uppercase; margin-bottom:6px; color:#888888;">Display Name:</label>`;
			const nameInp = targetDocument.createElement('input');
			nameInp.style.cssText = `width:100%; padding:8px 12px; font-size:12px; background:#121212; border:1px solid #2a2a2a; border-radius:6px; color:#ffffff; outline:none; box-sizing:border-box;`;
			nameInp.value = model.name;
			nameGrp.appendChild(nameInp);
			modalBox.appendChild(nameGrp);

			// Field: Model ID
			const modelIdGrp = targetDocument.createElement('div');
			modelIdGrp.innerHTML = `<label style="display:block; font-size:11px; font-weight:600; text-transform:uppercase; margin-bottom:6px; color:#888888;">Model Identifier:</label>`;
			const modelIdInp = targetDocument.createElement('input');
			modelIdInp.style.cssText = `width:100%; padding:8px 12px; font-size:12px; background:#121212; border:1px solid #2a2a2a; border-radius:6px; color:#ffffff; outline:none; box-sizing:border-box;`;
			modelIdInp.value = model.modelId;
			modelIdGrp.appendChild(modelIdInp);
			modalBox.appendChild(modelIdGrp);

			// Field: API Key Source
			const keyGrp = targetDocument.createElement('div');
			keyGrp.innerHTML = `<label style="display:block; font-size:11px; font-weight:600; text-transform:uppercase; margin-bottom:6px; color:#888888;">API Key Source:</label>`;
			const keySrcSelect = targetDocument.createElement('select');
			keySrcSelect.style.cssText = `width:100%; padding:8px 12px; font-size:12px; background:#121212; border:1px solid #2a2a2a; border-radius:6px; color:#ffffff; outline:none; box-sizing:border-box; margin-bottom:8px;`;

			let editKeyOpts = `<option value="auto">Auto-detect from configured AI LLM Providers</option>`;
			credentials.forEach(c => {
				const isSel = model.credentialId === c.id;
				editKeyOpts += `<option value="cred:${c.id}" ${isSel ? 'selected' : ''}>Link to Credential: ${c.name} (${c.providerId})</option>`;
			});
			const isCustomKey = !!model.apiKey;
			editKeyOpts += `<option value="custom" ${isCustomKey ? 'selected' : ''}>Enter Dedicated API Key for Voice...</option>`;
			keySrcSelect.innerHTML = editKeyOpts;
			keyGrp.appendChild(keySrcSelect);

			const dedicatedKeyInp = targetDocument.createElement('input');
			dedicatedKeyInp.type = 'password';
			dedicatedKeyInp.style.cssText = `width:100%; padding:8px 12px; font-size:12px; background:#121212; border:1px solid #2a2a2a; border-radius:6px; color:#ffffff; outline:none; box-sizing:border-box; display:${isCustomKey ? 'block' : 'none'};`;
			dedicatedKeyInp.placeholder = model.provider === 'gemini' ? 'Paste Google Gemini API Key (AIzaSy...)' : 'Paste API Key';
			dedicatedKeyInp.value = model.apiKey || '';
			keyGrp.appendChild(dedicatedKeyInp);

			keySrcSelect.onchange = () => {
				dedicatedKeyInp.style.display = keySrcSelect.value === 'custom' ? 'block' : 'none';
			};
			modalBox.appendChild(keyGrp);

			// Custom Endpoint (if provider === 'custom' or whisper)
			const endpGrp = targetDocument.createElement('div');
			endpGrp.style.display = model.provider === 'custom' ? 'block' : 'none';
			endpGrp.innerHTML = `<label style="display:block; font-size:11px; font-weight:600; text-transform:uppercase; margin-bottom:6px; color:#888888;">Custom Endpoint URL:</label>`;
			const endpInp = targetDocument.createElement('input');
			endpInp.style.cssText = `width:100%; padding:8px 12px; font-size:12px; background:#121212; border:1px solid #2a2a2a; border-radius:6px; color:#ffffff; outline:none; box-sizing:border-box;`;
			endpInp.placeholder = 'e.g. http://localhost:8000/v1/audio/transcriptions';
			endpInp.value = model.customUrl || '';
			endpGrp.appendChild(endpInp);
			modalBox.appendChild(endpGrp);

			// Inline Test Result Container
			const modalTestResult = targetDocument.createElement('div');
			modalTestResult.style.cssText = `display:none; padding:8px 12px; font-size:11.5px; border-radius:6px;`;
			modalBox.appendChild(modalTestResult);

			// Button Row
			const modalBtnRow = targetDocument.createElement('div');
			modalBtnRow.style.cssText = `display:flex; justify-content:space-between; align-items:center; margin-top:8px;`;

			const modalTestBtn = targetDocument.createElement('button');
			modalTestBtn.style.cssText = `
				background: rgba(56, 189, 248, 0.12);
				color: #38bdf8;
				border: 1px solid rgba(56, 189, 248, 0.35);
				border-radius: 6px;
				padding: 7px 16px;
				font-size: 11.5px;
				font-weight: 600;
				cursor: pointer;
				transition: all 0.15s ease;
			`;
			modalTestBtn.onmouseenter = () => {
				modalTestBtn.style.background = 'rgba(56, 189, 248, 0.22)';
				modalTestBtn.style.borderColor = 'rgba(56, 189, 248, 0.6)';
				modalTestBtn.style.color = '#ffffff';
				modalTestBtn.style.boxShadow = '0 0 10px rgba(56, 189, 248, 0.25)';
			};
			modalTestBtn.onmouseleave = () => {
				modalTestBtn.style.background = 'rgba(56, 189, 248, 0.12)';
				modalTestBtn.style.borderColor = 'rgba(56, 189, 248, 0.35)';
				modalTestBtn.style.color = '#38bdf8';
				modalTestBtn.style.boxShadow = 'none';
			};
			modalTestBtn.textContent = 'Test Connection';
			modalTestBtn.onclick = async () => {
				modalTestBtn.disabled = true;
				modalTestBtn.textContent = 'Testing...';
				modalTestResult.style.display = 'none';

				let tempKey = model.apiKey;
				let tempCredId = model.credentialId;
				if (keySrcSelect.value === 'custom') {
					tempKey = dedicatedKeyInp.value.trim();
					tempCredId = undefined;
				} else if (keySrcSelect.value.startsWith('cred:')) {
					tempCredId = keySrcSelect.value.substring(5);
					tempKey = undefined;
				} else {
					tempKey = undefined;
					tempCredId = undefined;
				}

				const testCandidate: IVoiceModel = {
					...model,
					name: nameInp.value.trim() || model.name,
					modelId: modelIdInp.value.trim() || model.modelId,
					apiKey: tempKey,
					credentialId: tempCredId,
					customUrl: endpInp.value.trim() || undefined
				};

				const res = await this.voiceModelService.testVoiceModel(testCandidate);
				modalTestBtn.disabled = false;
				modalTestBtn.textContent = 'Test Connection';

				modalTestResult.style.display = 'block';
				if (res.success) {
					modalTestResult.style.background = 'rgba(34, 197, 94, 0.1)';
					modalTestResult.style.border = '1px solid rgba(34, 197, 94, 0.3)';
					modalTestResult.style.color = '#4ade80';
					modalTestResult.textContent = `✓ ${res.message}`;
				} else {
					modalTestResult.style.background = 'rgba(244, 63, 94, 0.1)';
					modalTestResult.style.border = '1px solid rgba(244, 63, 94, 0.3)';
					modalTestResult.style.color = '#f43f5e';
					modalTestResult.textContent = `\u2717 ${res.message}`;
				}
			};
			modalBtnRow.appendChild(modalTestBtn);

			const rightBtns = targetDocument.createElement('div');
			rightBtns.style.cssText = `display:flex; gap:10px;`;

			const cancelBtn = targetDocument.createElement('button');
			cancelBtn.style.cssText = `
				background: rgba(255, 255, 255, 0.08);
				color: #e2e8f0;
				border: 1px solid rgba(255, 255, 255, 0.16);
				border-radius: 6px;
				padding: 7px 16px;
				font-size: 12px;
				font-weight: 500;
				cursor: pointer;
				transition: all 0.15s ease;
			`;
			cancelBtn.onmouseenter = () => {
				cancelBtn.style.background = 'rgba(255, 255, 255, 0.14)';
				cancelBtn.style.color = '#ffffff';
			};
			cancelBtn.onmouseleave = () => {
				cancelBtn.style.background = 'rgba(255, 255, 255, 0.08)';
				cancelBtn.style.color = '#e2e8f0';
			};
			cancelBtn.textContent = 'Cancel';
			cancelBtn.onclick = () => editOverlay.remove();
			rightBtns.appendChild(cancelBtn);

			const saveEditBtn = targetDocument.createElement('button');
			saveEditBtn.style.cssText = `
				background: linear-gradient(135deg, #2563eb, #1d4ed8);
				color: #ffffff;
				border: 1px solid rgba(59, 130, 246, 0.5);
				border-radius: 6px;
				padding: 7px 18px;
				font-size: 12px;
				font-weight: 600;
				cursor: pointer;
				box-shadow: 0 2px 8px rgba(37, 99, 235, 0.3);
				transition: all 0.15s ease;
			`;
			saveEditBtn.onmouseenter = () => {
				saveEditBtn.style.background = 'linear-gradient(135deg, #3b82f6, #2563eb)';
				saveEditBtn.style.boxShadow = '0 4px 14px rgba(37, 99, 235, 0.45)';
			};
			saveEditBtn.onmouseleave = () => {
				saveEditBtn.style.background = 'linear-gradient(135deg, #2563eb, #1d4ed8)';
				saveEditBtn.style.boxShadow = '0 2px 8px rgba(37, 99, 235, 0.3)';
			};
			saveEditBtn.textContent = 'Save Changes';
			saveEditBtn.onclick = async () => {
				let finalKey = model.apiKey;
				let finalCredId = model.credentialId;
				if (keySrcSelect.value === 'custom') {
					finalKey = dedicatedKeyInp.value.trim() || undefined;
					finalCredId = undefined;
				} else if (keySrcSelect.value.startsWith('cred:')) {
					finalCredId = keySrcSelect.value.substring(5);
					finalKey = undefined;
				} else {
					finalKey = undefined;
					finalCredId = undefined;
				}

				const updated: IVoiceModel = {
					...model,
					name: nameInp.value.trim() || model.name,
					modelId: modelIdInp.value.trim() || model.modelId,
					apiKey: finalKey,
					credentialId: finalCredId,
					customUrl: endpInp.value.trim() || undefined
				};

				await this.voiceModelService.updateVoiceModel(updated);
				this.notificationService.info(`Voice model '${updated.name}' updated successfully!`);
				editOverlay.remove();
				await this.renderContent(container, targetDocument);
			};
			rightBtns.appendChild(saveEditBtn);
			modalBtnRow.appendChild(rightBtns);
			modalBox.appendChild(modalBtnRow);

			targetDocument.body.appendChild(editOverlay);
		};

		// Section 3: Add / Register Voice Model Form (collapsible)
		const addFormCard = targetDocument.createElement('div');
		addFormCard.style.cssText = `
			background: #1c1c1c;
			border: 1px solid #2a2a2a;
			border-radius: 8px;
			padding: 20px;
			display: none;
			flex-direction: column;
			gap: 16px;
			margin-bottom: 24px;
		`;
		container.appendChild(addFormCard);

		addModelToggleBtn.onclick = () => {
			const isVisible = addFormCard.style.display === 'flex';
			addFormCard.style.display = isVisible ? 'none' : 'flex';
			addModelToggleBtn.textContent = isVisible ? '+ Add Voice Model' : '\u2715 Cancel';
			if (!isVisible) {
				addFormCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			}
		};

		const formTitle = targetDocument.createElement('h4');
		formTitle.style.cssText = `margin: 0; font-size: 14px; font-weight: 600; color: #ffffff;`;
		formTitle.textContent = 'Register New Speech-to-Text Model';
		addFormCard.appendChild(formTitle);

		const fieldLabelCss = `display: block; font-size: 11px; font-weight: 600; text-transform: uppercase; margin-bottom: 6px; color: #888888;`;
		const fieldInputCss = `width: 100%; padding: 8px 12px; font-size: 12px; background: #121212; border: 1px solid #2a2a2a; border-radius: 6px; color: #ffffff; outline: none; box-sizing: border-box;`;
		const hintCss = `font-size: 11.5px; color: #9ca3af; margin-top: 6px; line-height: 1.4;`;
		const makeLabel = (text: string) => {
			const label = targetDocument.createElement('label');
			label.style.cssText = fieldLabelCss;
			label.textContent = text;
			return label;
		};
		const makeOption = (value: string, text: string) => {
			const opt = targetDocument.createElement('option');
			opt.value = value;
			opt.textContent = text;
			return opt;
		};
		const OTHER_MODEL = '__other__';

		// Step 1: Provider
		const provGroup = targetDocument.createElement('div');
		provGroup.appendChild(makeLabel('1. Provider'));
		const provSelect = targetDocument.createElement('select');
		provSelect.style.cssText = fieldInputCss;
		for (const p of VOICE_PROVIDER_CATALOG) {
			provSelect.appendChild(makeOption(p.id, p.label));
		}
		provGroup.appendChild(provSelect);
		addFormCard.appendChild(provGroup);

		// Step 2: Model (speech-to-text models of the chosen provider)
		const modelGroup = targetDocument.createElement('div');
		modelGroup.appendChild(makeLabel('2. Speech-to-Text Model'));
		const modelSelect = targetDocument.createElement('select');
		modelSelect.style.cssText = fieldInputCss;
		const modelIdInput = targetDocument.createElement('input');
		modelIdInput.style.cssText = fieldInputCss + 'margin-top: 8px;';
		modelIdInput.placeholder = 'Model ID, e.g. whisper-large-v3';
		const modelHint = targetDocument.createElement('div');
		modelHint.style.cssText = hintCss;
		modelGroup.appendChild(modelSelect);
		modelGroup.appendChild(modelIdInput);
		modelGroup.appendChild(modelHint);
		addFormCard.appendChild(modelGroup);

		// Endpoint (custom provider only)
		const endpointGroup = targetDocument.createElement('div');
		endpointGroup.appendChild(makeLabel('Endpoint URL'));
		const endpointInput = targetDocument.createElement('input');
		endpointInput.style.cssText = fieldInputCss;
		endpointInput.placeholder = 'e.g. http://localhost:8000/v1/audio/transcriptions';
		endpointGroup.appendChild(endpointInput);
		addFormCard.appendChild(endpointGroup);

		// Step 3: API key
		const keyGroup = targetDocument.createElement('div');
		keyGroup.appendChild(makeLabel('3. API Key'));
		const keySourceSelect = targetDocument.createElement('select');
		keySourceSelect.style.cssText = fieldInputCss;
		const customKeyInput = targetDocument.createElement('input');
		customKeyInput.type = 'password';
		customKeyInput.style.cssText = fieldInputCss + 'margin-top: 8px; display: none;';
		customKeyInput.placeholder = 'Paste secret API Key (stored locally)';
		const keyHint = targetDocument.createElement('div');
		keyHint.style.cssText = hintCss;
		keyGroup.appendChild(keySourceSelect);
		keyGroup.appendChild(customKeyInput);
		keyGroup.appendChild(keyHint);
		addFormCard.appendChild(keyGroup);
		keySourceSelect.onchange = () => {
			customKeyInput.style.display = keySourceSelect.value === 'custom' ? 'block' : 'none';
		};

		// Step 4: Display name (auto-filled until the user edits it)
		const nameGroup = targetDocument.createElement('div');
		nameGroup.appendChild(makeLabel('4. Display Name (optional)'));
		const nameInput = targetDocument.createElement('input');
		nameInput.style.cssText = fieldInputCss;
		let nameEdited = false;
		nameInput.oninput = () => { nameEdited = nameInput.value.trim().length > 0; };
		nameGroup.appendChild(nameInput);
		addFormCard.appendChild(nameGroup);

		const currentProvider = () => VOICE_PROVIDER_CATALOG.find(p => p.id === provSelect.value) ?? VOICE_PROVIDER_CATALOG[0];
		const currentModelId = () => (modelSelect.style.display === 'none' || modelSelect.value === OTHER_MODEL) ? modelIdInput.value.trim() : modelSelect.value;

		const updateModelDetails = () => {
			const provider = currentProvider();
			const option = provider.models.find(m => m.id === modelSelect.value);
			const isOther = provider.models.length === 0 || modelSelect.value === OTHER_MODEL;
			modelIdInput.style.display = isOther ? 'block' : 'none';
			modelHint.textContent = option ? `${option.description} Model ID: ${option.id}` : (provider.id === 'custom' ? 'The model name your endpoint expects.' : 'Enter any speech-to-text model ID this provider supports.');
			if (!nameEdited) {
				nameInput.value = '';
				nameInput.placeholder = option ? `${option.label}` : `${provider.label} voice model`;
			}
		};

		const updateProviderDetails = () => {
			const provider = currentProvider();

			modelSelect.textContent = '';
			for (const m of provider.models) {
				modelSelect.appendChild(makeOption(m.id, m.recommended ? `${m.label} (Recommended)` : m.label));
			}
			if (provider.models.length > 0) {
				modelSelect.appendChild(makeOption(OTHER_MODEL, 'Other (enter model ID)...'));
			}
			modelSelect.style.display = provider.models.length > 0 ? 'block' : 'none';
			modelIdInput.value = '';
			endpointGroup.style.display = provider.id === 'custom' ? 'block' : 'none';

			const matching = provider.credentialProviderIds.length === 0
				? credentials
				: credentials.filter(c => provider.credentialProviderIds.includes(c.providerId) && c.isEnabled !== false);
			keySourceSelect.textContent = '';
			for (const c of matching) {
				keySourceSelect.appendChild(makeOption(`cred:${c.id}`, `Use saved key: ${c.name}`));
			}
			if (provider.id === 'custom') {
				keySourceSelect.appendChild(makeOption('auto', 'No API key needed'));
			}
			keySourceSelect.appendChild(makeOption('custom', 'Enter a dedicated API key for voice...'));
			keySourceSelect.selectedIndex = 0;
			customKeyInput.style.display = keySourceSelect.value === 'custom' ? 'block' : 'none';
			keyHint.style.color = '#9ca3af';
			if (matching.length > 0 || provider.id === 'custom') {
				keyHint.textContent = provider.id === 'custom' ? 'Only needed if your endpoint requires a Bearer token.' : `Found ${matching.length} saved ${provider.label} key(s) in AI LLM Providers.`;
			} else {
				keyHint.style.color = '#fbbf24';
				keyHint.textContent = `No ${provider.label} key found in AI LLM Providers. Paste one here, or add it under AI LLM Providers first.`;
			}

			updateModelDetails();
		};

		provSelect.onchange = updateProviderDetails;
		modelSelect.onchange = updateModelDetails;
		updateProviderDetails();

		// Set as default checkbox
		const checkRow = targetDocument.createElement('div');
		checkRow.style.cssText = `display: flex; align-items: center; gap: 8px; margin-top: 4px;`;
		const defaultCheckbox = targetDocument.createElement('input');
		defaultCheckbox.type = 'checkbox';
		defaultCheckbox.id = 'set-default-voice-model-check';
		defaultCheckbox.checked = true;
		const checkLabel = targetDocument.createElement('label');
		checkLabel.htmlFor = 'set-default-voice-model-check';
		checkLabel.style.cssText = `font-size: 12px; color: #cccccc; cursor: pointer;`;
		checkLabel.textContent = 'Set as Active Default voice model for Agent Central';
		checkRow.appendChild(defaultCheckbox);
		checkRow.appendChild(checkLabel);
		addFormCard.appendChild(checkRow);

		// Form Action Buttons
		const formBtnRow = targetDocument.createElement('div');
		formBtnRow.style.cssText = `display: flex; justify-content: flex-end; gap: 10px; margin-top: 8px;`;

		const saveModelBtn = targetDocument.createElement('button');
		saveModelBtn.style.cssText = `
			background: #2563eb;
			color: #ffffff;
			border: none;
			border-radius: 6px;
			padding: 7px 18px;
			font-size: 12px;
			font-weight: 600;
			cursor: pointer;
		`;
		saveModelBtn.textContent = 'Save Voice Model';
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
			saveModelBtn.textContent = 'Saving & testing...';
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

			this.notificationService.info(`Voice model "${name}" registered successfully!`);
			await this.renderContent(container, targetDocument);
		};

		formBtnRow.appendChild(saveModelBtn);
		addFormCard.appendChild(formBtnRow);
	}

	private async renderCustomizationsTab(container: HTMLElement, _targetDocument: Document): Promise<void> {
		this._customizationsDisposables.clear();
		const store = this._customizationsDisposables;
		const homePath = this.pathService.userHome({ preferLocal: true }).fsPath;

		const header = append(container, $('div', { style: 'margin-bottom: 24px;' }));
		append(header, $('h3', { style: 'margin:0 0 8px 0;font-size:18px;font-weight:600;color:#ffffff;' }, 'Agent Customizations Settings'));
		append(header, $('p', { style: 'margin:0;font-size:13px;color:#888888;line-height:1.5;' },
			'AnyAgent keeps everything that is not stored in a workspace (templates, components, workflow run history) in one global folder. Workflows, agents and tickets always live inside a workspace you choose.'));

		const formCard = append(container, $('div', { style: 'background: #1c1c1c; border: 1px solid #2a2a2a; border-radius: 8px; padding: 20px; display: flex; flex-direction: column; gap: 16px; margin-bottom: 24px;' }));

		interface IPathRow { readonly input: HTMLInputElement; readonly hint: HTMLElement }
		const createPathRow = (label: string, storageKey: string, placeholder: string, browseTitle: string): IPathRow => {
			const group = append(formCard, $('div'));
			append(group, $('label', { style: 'display: block; font-size: 11px; opacity: 0.85; font-weight: 600; text-transform: uppercase; margin-bottom: 6px; letter-spacing: 0.05em; color: #888888;' }, label));
			const row = append(group, $('div', { style: 'display: flex; gap: 8px; align-items: center;' }));
			const input = append(row, $<HTMLInputElement>('input', { style: 'flex: 1; padding: 8px 12px; font-size: 12px; background: #121212; border: 1px solid #2a2a2a; border-radius: 6px; color: #ffffff; outline: none; box-sizing: border-box;' }));
			input.value = this._storageService.get(storageKey, StorageScope.PROFILE, '');
			input.placeholder = placeholder;
			const browseBtn = append(row, $<HTMLButtonElement>('button', { style: 'display: flex; align-items: center; justify-content: center; width: 32px; height: 32px; background: #262626; border: 1px solid #2a2a2a; border-radius: 6px; color: #cccccc; cursor: pointer;' }));
			browseBtn.title = browseTitle;
			browseBtn.setAttribute('aria-label', browseTitle);
			append(browseBtn, renderIcon(Codicon.folderOpened));
			const hint = append(group, $('div', { style: 'margin-top: 6px; font-size: 11px; color: #777777; line-height: 1.4; word-break: break-all;' }));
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
		const typeRow = createPathRow('Global Custom Modules (Templates) Storage Path', ANYAGENT_GLOBAL_ENTITY_TYPE_PATH_KEY, `Default: <global folder>/${AnyAgentGlobalSubfolder.EntityType}`, 'Choose the global templates folder');
		const componentRow = createPathRow('Global Components Storage Path', ANYAGENT_GLOBAL_ENTITY_COMPONENT_PATH_KEY, `Default: <global folder>/${AnyAgentGlobalSubfolder.EntityComponent}`, 'Choose the global components folder');

		const resolveFromInputs = () => resolveAnyAgentGlobalPaths({
			globalDataPath: rootRow.input.value,
			entityTypePath: typeRow.input.value,
			entityComponentPath: componentRow.input.value
		}, homePath);
		const updateHints = () => {
			const paths = resolveFromInputs();
			const hintFor = (row: IPathRow, effective: string, extra?: string) => {
				const error = validateGlobalPathInput(row.input.value);
				row.hint.style.color = error ? '#f87171' : '#777777';
				row.hint.textContent = error ?? `In use: ${effective}${extra ? ` ${extra}` : ''}`;
			};
			hintFor(rootRow, paths.root, `(run history goes to ${AnyAgentGlobalSubfolder.WorkflowHistory}/)`);
			hintFor(typeRow, paths.entityType);
			hintFor(componentRow, paths.entityComponent);
		};
		updateHints();

		const btnRow = append(formCard, $('div', { style: 'display: flex; justify-content: flex-end; gap: 12px; margin-top: 10px;' }));
		const saveBtn = append(btnRow, $<HTMLButtonElement>('button', { style: 'background: #38bdf8; color: #0f172a; border: none; border-radius: 6px; padding: 8px 16px; font-size: 12px; font-weight: 600; cursor: pointer;' }, 'Save Changes'));
		store.add(addDisposableListener(saveBtn, 'click', async () => {
			const rows: Array<[IPathRow, string]> = [[rootRow, ANYAGENT_GLOBAL_DATA_PATH_KEY], [typeRow, ANYAGENT_GLOBAL_ENTITY_TYPE_PATH_KEY], [componentRow, ANYAGENT_GLOBAL_ENTITY_COMPONENT_PATH_KEY]];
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
			this.notificationService.info('AnyAgent global folder settings saved.');
		}));
	}

	private async renderGenericTab(container: HTMLElement, targetDocument: Document, tabId: string): Promise<void> {
		this.setElementHTML(container, `
			<h3 style="margin:0 0 8px 0;font-size:18px;font-weight:600;color:#ffffff;">${tabId} Settings</h3>
			<p style="margin:0 0 20px 0;font-size:13px;color:#888888;line-height:1.5;">Customize settings and configuration options for ${tabId}.</p>
			<div style="background:#1c1c1c; border:1px solid #2a2a2a; border-radius:8px; padding:24px; text-align:center; color:#888888; font-size:13px;">
				Any Agent ${tabId} settings framework is ready. Custom settings will be populated here.
			</div>
		`);
	}
}

