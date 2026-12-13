/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/agentsManager.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { ViewPane, IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { URI } from '../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Action } from '../../../../base/common/actions.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';

import { IAgentsManagerService, IAgentItem, AgentScopeType, resolveDefaultModelId } from '../common/agentsManager.js';
import { IEntityPersistenceService } from '../../entityPersistence/common/entityPersistence.js';
import { createOrEditAgentDialog } from './agentEditorDialog.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { VIEW_ID } from '../../files/common/files.js';
import { dirname } from '../../../../base/common/resources.js';

import { IEditorService } from '../../../services/editor/common/editorService.js';
import { EntityDetailEditorInput } from '../../workspacesExplorer/browser/entityDetailEditorInput.js';

export class AgentsManagerPane extends ViewPane {
	private containerEl?: HTMLElement;
	private renderVersion = 0;
	private filterText = '';

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@INotificationService private readonly notificationService: INotificationService,
		@IDialogService private readonly dialogService: IDialogService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@ICommandService private readonly commandService: ICommandService,
		@IEntityPersistenceService private readonly entityPersistenceService: IEntityPersistenceService,
		@IAgentsManagerService private readonly agentsManagerService: IAgentsManagerService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IWorkspaceEditingService private readonly workspaceEditingService: IWorkspaceEditingService,
		@IViewsService private readonly viewsService: IViewsService,
		@IFileService private readonly fileService: IFileService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IEditorService private readonly editorService: IEditorService
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);

		// Proactively update title on agent change or load
		const refreshAgentsPane = () => {
			if (this.isBodyVisible() && this.containerEl) {
				this.renderContent();
			} else {
				this.updatePaneTitle();
			}
		};
		this._register(this.agentsManagerService.onDidChangeAgents(refreshAgentsPane));
		this._register(this.entityPersistenceService.onDidChangeSnapshots(refreshAgentsPane));

		// Accordion Exclusive Single Expansion: Notify service when this pane is expanded
		this._register(this.onDidChangeBodyVisibility(visible => {
			if (visible) {
				this.agentsManagerService.notifyPaneExpanded(this.id);
				this.renderContent();
			}
		}));

		// Handle target pane expansion or collapse
		this._register(this.agentsManagerService.onDidExpandPane(expandedId => {
			if (expandedId === this.id) {
				if (!this.isExpanded()) {
					this.setExpanded(true);
				}
			} else if (this.isExpanded()) {
				this.setExpanded(false);
			}
		}));

		// Trigger initial title count calculation
		this.updatePaneTitle();
	}

	private async showInExplorer(resourceUri: URI): Promise<void> {
		try {
			const exists = await this.fileService.exists(resourceUri);
			if (!exists) {
				this.notificationService.warn(`Path does not exist: ${resourceUri.fsPath}`);
				return;
			}
			const stat = await this.fileService.resolve(resourceUri);
			const targetDir = stat.isDirectory ? resourceUri : dirname(resourceUri);

			const currentFolders = this.workspaceContextService.getWorkspace().folders;
			const isInside = currentFolders.some(f => this.uriIdentityService.extUri.isEqualOrParent(resourceUri, f.uri));

			if (!isInside) {
				await this.workspaceEditingService.addFolders([{ uri: targetDir }]);
			}

			await this.viewsService.openView(VIEW_ID, true);
			await this.commandService.executeCommand('revealInExplorer', resourceUri);
		} catch (err) {
			this.notificationService.error(`Failed to show in explorer: ${err}`);
		}
	}

	protected override renderHeaderTitle(container: HTMLElement, title: string): void {
		super.renderHeaderTitle(container, title);
		this.updatePaneTitle();
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		container.classList.add('agents-manager-viewpane');

		this.containerEl = append(container, $('.agents-manager-main-container'));
		this.renderContent();
	}

	private getTargetScope(): 'all' | 'workspace' | 'independent' {
		if (this.id.endsWith('.workspace')) {
			return 'workspace';
		}
		if (this.id.endsWith('.standalone') || this.id.endsWith('.independent')) {
			return 'independent';
		}
		return 'all';
	}

	private isIndependentAgent(a: IAgentItem): boolean {
		const folderLower = (a.folderPath || '').toLowerCase();
		if (folderLower.includes('/documents/agents/')) {
			return true;
		}
		if (a.scopeType === 'none' || a.scopeName === 'Independent' || a.scopeName === 'Standalone') {
			return true;
		}
		return false;
	}

	private async updatePaneTitle(): Promise<void> {
		const allAgents = await this.agentsManagerService.getAgents();
		const targetScope = this.getTargetScope();
		let scopedAgents = allAgents;
		if (targetScope === 'workspace') {
			scopedAgents = allAgents.filter(a => !this.isIndependentAgent(a));
		} else if (targetScope === 'independent') {
			scopedAgents = allAgents.filter(a => this.isIndependentAgent(a));
		}
		const baseTitles: Record<string, string> = {
			all: 'All Agents',
			workspace: 'Workspace Agents',
			independent: 'Independent Agents'
		};
		const baseName = baseTitles[targetScope] || 'Agents';
		this.updateTitle(`${baseName} (${scopedAgents.length})`);
	}

	private async renderContent(): Promise<void> {
		if (!this.containerEl) {
			return;
		}

		const currentVersion = ++this.renderVersion;
		clearNode(this.containerEl);

		const allAgents = await this.agentsManagerService.getAgents();
		if (this.renderVersion !== currentVersion || !this.containerEl) {
			return;
		}

		const targetScope = this.getTargetScope();

		// Filter by View Pane Scope
		let scopedAgents = allAgents;
		if (targetScope === 'workspace') {
			scopedAgents = allAgents.filter(a => !this.isIndependentAgent(a));
		} else if (targetScope === 'independent') {
			scopedAgents = allAgents.filter(a => this.isIndependentAgent(a));
		}

		// Update Native View Pane Header Title with Dynamic Item Count
		this.updatePaneTitle();

		// Filter by Search Text
		const filteredAgents = scopedAgents.filter(a => {
			if (!this.filterText) {
				return true;
			}
			return a.name.toLowerCase().includes(this.filterText) ||
				(a.title && a.title.toLowerCase().includes(this.filterText)) ||
				(a.ticketId && a.ticketId.toLowerCase().includes(this.filterText)) ||
				a.role.toLowerCase().includes(this.filterText) ||
				(a.model && a.model.modelId.toLowerCase().includes(this.filterText)) ||
				a.scopeName.toLowerCase().includes(this.filterText);
		});

		// --- 1. Filter Bar ---
		const filterRow = append(this.containerEl, $('.agents-filter-row'));
		const filterInput = append(filterRow, $('input.filter-input')) as HTMLInputElement;
		filterInput.type = 'text';
		filterInput.placeholder = `Search ${targetScope === 'all' ? 'all' : targetScope} agents by title, role or model...`;
		filterInput.value = this.filterText;

		filterInput.oninput = () => {
			this.filterText = filterInput.value.toLowerCase().trim();
			this.renderContent();
		};

		// --- 2. Agent Cards List Body ---
		const listBody = append(this.containerEl, $('.agents-list-body'));

		if (filteredAgents.length === 0) {
			const emptyItem = append(listBody, $('.empty-agent-item'));
			emptyItem.style.display = 'flex';
			emptyItem.style.flexDirection = 'column';
			emptyItem.style.alignItems = 'center';
			emptyItem.style.justifyContent = 'center';
			emptyItem.style.padding = '18px 10px';
			emptyItem.style.color = '#777777';
			emptyItem.style.fontSize = '11.5px';
			emptyItem.style.gap = '8px';

			const emptyText = append(emptyItem, $('span'));
			emptyText.textContent = targetScope === 'all' ? 'No AI Agents created yet.' : `No ${targetScope} agents registered yet.`;

			const createBtn = append(emptyItem, $('button.monaco-button', {
				style: 'padding: 4px 10px; font-size: 11px; border-radius: 4px; cursor: pointer; background: rgba(56, 189, 248, 0.15); border: 1px solid rgba(56, 189, 248, 0.35); color: #38bdf8; font-weight: 600;'
			}));
			createBtn.innerText = '+ Create Agent';
			createBtn.onclick = () => {
				const defaultScope: AgentScopeType = targetScope === 'independent' ? 'none' : 'workspace';
				this.instantiationService.invokeFunction(accessor => createOrEditAgentDialog(accessor, undefined, defaultScope));
			};
			return;
		}

		const scopeBadgeColors: Record<string, string> = {
			all: '#38bdf8',
			workspace: '#38bdf8',
			project: '#60a5fa',
			job: '#fbbf24',
			workflow: '#eab308',
			none: '#94a3b8'
		};

		for (const agent of filteredAgents) {
			const scopeColor = scopeBadgeColors[agent.scopeType] || '#38bdf8';
			await this.renderAgentCard(listBody, agent, scopeColor);
		}
	}

	private async renderAgentCard(parent: HTMLElement, agent: IAgentItem, scopeColor: string): Promise<void> {
		const displayTitle = agent.title || agent.name;
		const displayTicketId = agent.ticketId || (agent.folderPath ? agent.folderPath.split('/').filter(Boolean).pop() : '') || '';

		const card = append(parent, $('.agent-item-card'));
		card.draggable = true;
		card.style.cursor = 'pointer';
		card.onclick = async () => {
			try {
				let folderUri: URI | undefined;
				if (agent.folderPath && (await this.fileService.exists(URI.file(agent.folderPath)))) {
					folderUri = URI.file(agent.folderPath);
				} else {
					folderUri = await this.agentsManagerService.ensureAgentFolder(agent.id);
				}

				if (folderUri) {
					await this.editorService.openEditor(new EntityDetailEditorInput(folderUri, displayTitle), { pinned: true });
				} else {
					this.notificationService.warn(`Could not locate entity folder for Agent '${displayTitle}'.`);
				}
			} catch (err) {
				this.notificationService.error(`Failed to open agent details: ${err}`);
			}
		};
		card.ondragstart = (e) => {
			e.stopPropagation();
			if (e.dataTransfer) {
				e.dataTransfer.setData('text/plain', `any-agent-import:agent:${displayTitle}`);
				e.dataTransfer.effectAllowed = 'copy';
			}
			card.style.opacity = '0.5';
		};
		card.ondragend = () => {
			card.style.opacity = '1';
		};

		// Disk Inspection for missing agent folder
		let isMissing = false;
		if (agent.folderPath) {
			try {
				isMissing = !await this.fileService.exists(URI.file(agent.folderPath));
			} catch {
				isMissing = true;
			}
		} else {
			isMissing = true;
		}

		if (isMissing) {
			card.style.borderColor = 'rgba(244, 63, 94, 0.45)';
			card.style.backgroundColor = 'rgba(244, 63, 94, 0.05)';
		}

		// Card Header: Icon + Name + Status + Actions
		const cardHeader = append(card, $('.card-header'));

		const cardLeft = append(cardHeader, $('.card-left'));

		const iconMap: Record<string, ThemeIcon> = {
			robot: Codicon.robot,
			sparkle: Codicon.sparkle,
			code: Codicon.code,
			beaker: Codicon.beaker,
			terminal: Codicon.terminal
		};

		const aIcon = append(cardLeft, $('span' + ThemeIcon.asCSSSelector(iconMap[agent.avatarIcon] || Codicon.robot)));
		aIcon.style.fontSize = '14px';
		aIcon.style.color = isMissing ? '#ef4444' : '#38bdf8';
		aIcon.style.flexShrink = '0';

		const nameText = append(cardLeft, $('span.agent-name'));
		nameText.textContent = displayTitle;
		nameText.title = displayTicketId ? `${displayTitle} (${displayTicketId})` : displayTitle;

		// Card Right Actions
		const cardActions = append(cardHeader, $('.card-actions'));

		if (displayTicketId) {
			const idBadge = append(cardActions, $('span', {
				style: 'font-size: 8px; padding: 1px 5px; border-radius: 3px; background: rgba(56, 189, 248, 0.18); color: #38bdf8; font-weight: 600; text-transform: uppercase; margin-right: 4px;'
			}, displayTicketId));
			idBadge.title = `Ticket ID: ${displayTicketId} · Type: AGENT`;
		}

		if (isMissing) {
			// allow-any-unicode-next-line
			// Remove Action (Trash 🗑️)
			const removeBtn = append(cardActions, $('span' + ThemeIcon.asCSSSelector(Codicon.trash)));
			removeBtn.style.fontSize = '12px';
			removeBtn.style.color = '#f43f5e';
			removeBtn.style.cursor = 'pointer';
			removeBtn.style.opacity = '0.9';
			removeBtn.title = 'Remove Missing Agent Record from List';
			removeBtn.onclick = async (e) => {
				e.stopPropagation();
				const confirm = await this.dialogService.confirm({
					type: 'warning',
					message: `Remove missing agent '${agent.name}'?`,
					detail: `The physical folder for this agent no longer exists on disk. This action will remove its record from your agent list.`,
					primaryButton: 'Remove'
				});
				if (confirm.confirmed) {
					await this.agentsManagerService.removeAgent(agent.id);
					this.notificationService.status(`Agent '${agent.name}' removed from list.`, { hideAfter: 3000 });
				}
			};
		} else {
			// Assign Task Action
			const runBtn = append(cardActions, $('span' + ThemeIcon.asCSSSelector(Codicon.play)));
			runBtn.style.fontSize = '12px';
			runBtn.style.color = '#22c55e';
			runBtn.style.cursor = 'pointer';
			runBtn.style.opacity = '0.85';
			runBtn.title = 'Assign Task to Agent';
			runBtn.onclick = async (e) => {
				e.stopPropagation();
				const taskTitle = await this.quickInputService.input({
					prompt: `Assign New Task to AI Agent '${agent.name}'`,
					placeHolder: 'e.g. Implement user authentication, Refactor API response handler',
					validateInput: async (val) => val.trim() ? null : 'Task title cannot be empty'
				});

				if (taskTitle) {
					const taskDescription = await this.quickInputService.input({
						prompt: 'Enter Task Details & Requirements (Optional)',
						placeHolder: 'e.g. Ensure unit tests pass and work_log is updated.'
					});

					await this.agentsManagerService.assignTaskToAgent(agent.id, taskTitle, taskDescription || '');
					this.notificationService.status(`Task '${taskTitle}' assigned to Agent '${agent.name}'! Logged in work_log.md.`, { hideAfter: 3000 });
				}
			};
		}

		// Status Badge (Appended to Card Actions at the far right)
		const statusDot = append(cardActions, $('span.status-dot'));
		if (isMissing) {
			statusDot.style.background = '#ef4444';
			statusDot.title = 'Warning: Agent folder not found on disk';
		} else {
			statusDot.style.background = agent.status === 'busy' ? '#eab308' : agent.status === 'offline' ? '#6b7280' : '#22c55e';
			statusDot.title = `Status: ${agent.status}`;
		}

		// Right Click Context Menu for secondary actions
		card.oncontextmenu = (e) => {
			e.preventDefault();
			e.stopPropagation();

			const actions: Action[] = [];

			if (isMissing) {
				actions.push(new Action('delete_missing_agent', 'Remove Missing Agent Record', ThemeIcon.asClassName(Codicon.trash), true, async () => {
					const confirm = await this.dialogService.confirm({
						type: 'warning',
						message: `Remove missing agent '${agent.name}'?`,
						detail: `The physical folder for this agent no longer exists on disk. This action will remove its record from your agent list.`,
						primaryButton: 'Remove'
					});
					if (confirm.confirmed) {
						await this.agentsManagerService.removeAgent(agent.id);
						this.notificationService.status(`Agent '${agent.name}' removed from list.`, { hideAfter: 3000 });
					}
				}));
			} else {
				actions.push(new Action('open_agent_details', 'Open Agent Details', ThemeIcon.asClassName(Codicon.layoutSidebarRightOff), true, async () => {
					try {
						const folderUri = await this.agentsManagerService.ensureAgentFolder(agent.id);
						if (folderUri) {
							await this.editorService.openEditor(new EntityDetailEditorInput(folderUri, agent.name), { pinned: true });
						} else {
							this.notificationService.warn(`Cannot open agent details: folder not found on disk.`);
						}
					} catch (err) {
						this.notificationService.error(`Failed to open agent details: ${err}`);
					}
				}));

				if (agent.folderPath) {
					const agentFolderUri = URI.file(agent.folderPath);
					actions.push(new Action('show_in_explorer', 'Show in Explorer', ThemeIcon.asClassName(Codicon.folderLibrary), true, async () => {
						await this.showInExplorer(agentFolderUri);
					}));
					actions.push(new Action('open_agent_folder', 'Open Instruction Preview', ThemeIcon.asClassName(Codicon.folderOpened), true, async () => {
						const instructionUri = URI.file(`${agent.folderPath}/.agents/instruction.md`);
						try {
							await this.commandService.executeCommand('markdown.showPreview', instructionUri);
						} catch {
							await this.openerService.open(instructionUri);
						}
					}));
				}
				actions.push(new Action('edit_agent', 'Edit Configuration', ThemeIcon.asClassName(Codicon.edit), true, async () => {
					this.instantiationService.invokeFunction(accessor => createOrEditAgentDialog(accessor, agent));
				}));

				actions.push(new Action('delete_agent', 'Delete Agent', ThemeIcon.asClassName(Codicon.trash), true, async () => {
					await this.agentsManagerService.removeAgent(agent.id);
					this.notificationService.status(`Agent '${agent.name}' removed.`, { hideAfter: 3000 });
				}));
			}

			this.contextMenuService.showContextMenu({
				getAnchor: () => ({ x: e.clientX, y: e.clientY }),
				getActions: () => actions
			});
		};

		// Role Subtitle
		const roleRow = append(card, $('.role-row'));
		if (isMissing) {
			roleRow.textContent = 'Files missing on disk. Use the trash icon to remove the record.';
			roleRow.style.color = '#f43f5e';
		} else if (agent.role && !agent.role.endsWith('Agent')) {
			roleRow.textContent = agent.role;
		} else {
			roleRow.style.display = 'none';
		}

		// Meta Row: Model Badge + Scope Badge
		const metaRow = append(card, $('.meta-row'));

		const modelBadge = append(metaRow, $('span.model-badge'));
		modelBadge.textContent = agent.model?.modelId || resolveDefaultModelId(agent.model?.providerId, 'gemini-2.5-flash');

		const scopeBadge = append(metaRow, $('span.scope-badge'));
		let scopeName = agent.scopeName;
		if (agent.scopeType === 'workspace') {
			scopeName = scopeName.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-');
		}
		scopeBadge.textContent = scopeName;
		scopeBadge.style.color = isMissing ? '#ef4444' : scopeColor;

		// Prompt Preview
		const promptPreview = append(card, $('.prompt-preview'));
		promptPreview.textContent = `"${agent.systemPrompt}"`;

		const hoverMarkdown = {
			markdown: new MarkdownString(agent.systemPrompt),
			markdownNotSupportedFallback: agent.systemPrompt
		};
		this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), promptPreview, hoverMarkdown));
	}
}

