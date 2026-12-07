/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IAgentItem, IAgentProfilePatch, IAgentsManagerService, AgentScopeType, getGlobalDefaultModel, resolveDefaultModelId } from '../common/agentsManager.js';
import { IEntityPersistenceService } from '../../entityPersistence/common/entityPersistence.js';
import { AuthenticationSession, IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { LatestPassRunner } from '../../../services/authentication/common/latestPass.js';
import { agentRegistryEditOf } from '../../workspacesExplorer/common/agentProfile.js';
import { writeAgentRegistryEdit } from '../../workspacesExplorer/browser/agentProfileOps.js';

const STORAGE_KEY = 'workbench.agentsManager.agents';

export class AgentsManagerService extends Disposable implements IAgentsManagerService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeAgents = this._register(new Emitter<void>());
	readonly onDidChangeAgents: Event<void> = this._onDidChangeAgents.event;

	private readonly _onDidExpandPane = this._register(new Emitter<string>());
	readonly onDidExpandPane: Event<string> = this._onDidExpandPane.event;

	private _agents: IAgentItem[] = [];

	private activeUserEmail: string = '';
	private _userResolved = false;
	private readonly activeUserInitPromise: Promise<void>;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IEntityPersistenceService private readonly entityPersistenceService: IEntityPersistenceService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService
	) {
		super();

		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(e => {
			if (e.key === this.agentsStorageKey) {
				this._loadAgents();
				this._onDidChangeAgents.fire();
			}
		}));

		this._register(this.entityPersistenceService.onDidChangeSnapshots(() => {
			this._onDidChangeAgents.fire();
		}));

		this._register(this.authenticationService.onDidChangeSessions(async () => {
			await this.updateActiveUser();
		}));

		this._register(this.authenticationService.onDidRegisterAuthenticationProvider(async () => {
			await this.updateActiveUser();
		}));

		// CI-116: a provider declared later (its extension enabled when the folder is trusted) is asked too
		this._register(this.authenticationService.onDidChangeDeclaredProviders(async () => {
			await this.updateActiveUser();
		}));

		this.activeUserInitPromise = this.updateActiveUser();
	}

	/** CI-116: overlapping passes; only the latest applies its answer (a slow, older one is stale). */
	private readonly activeUserPasses = new LatestPassRunner();

	private updateActiveUser(): Promise<void> {
		return this.activeUserPasses.run(isLatest => this.doUpdateActiveUser(isLatest));
	}

	private async doUpdateActiveUser(isLatest: () => boolean): Promise<void> {
		try {
			const providers = ['google', 'github', 'microsoft', 'apple', ...this.authenticationService.declaredProviders.map(p => p.id)];
			const uniqueProviders = Array.from(new Set(providers));

			const sessionPromises = uniqueProviders.map(async providerId => {
				let timeoutId: ReturnType<typeof setTimeout> | undefined;
				try {
					const sessionsPromise = this.authenticationService.getSessions(providerId, undefined, undefined, true);
					const timeoutPromise = new Promise<readonly AuthenticationSession[]>(resolve => {
						timeoutId = setTimeout(() => resolve([]), 5000);
					});
					// Some providers also expose the account e-mail at runtime.
					const sessions: ReadonlyArray<AuthenticationSession & { readonly account: { readonly email?: string } }> = await Promise.race([sessionsPromise, timeoutPromise]);
					clearTimeout(timeoutId);
					if (sessions && sessions.length > 0) {
						return { providerId, session: sessions[0] };
					}
				} catch {
					clearTimeout(timeoutId);
				}
				return null;
			});

			const results = await Promise.all(sessionPromises);
			if (!isLatest()) {
				return; // CI-116: a newer pass started meanwhile; its answer wins
			}
			const activeResult = results.find(r => r !== null && r !== undefined);
			let newUserIdentifier = '';

			if (activeResult) {
				const label = activeResult.session.account.label || activeResult.session.account.email || '';
				const match = label.match(/\(([^)]+)\)/);
				newUserIdentifier = (match ? match[1] : label).trim().toLowerCase();
			}

			// UI-101: the first pass always loads (signed out, '' equals the initial value and the stored agents were never
			// read; the Agents view stayed empty), like the credential service
			if (newUserIdentifier !== this.activeUserEmail || !this._userResolved) {
				this._userResolved = true;
				this.activeUserEmail = newUserIdentifier;
				this._loadAgents();
				this._onDidChangeAgents.fire();
			}
		} catch (err) {
			console.error('Failed to update active user in AgentsManagerService:', err);
		}
	}

	private get agentsStorageKey(): string {
		return `${STORAGE_KEY}:${this.activeUserEmail || 'unauthenticated'}`;
	}

	notifyPaneExpanded(paneId: string): void {
		this._onDidExpandPane.fire(paneId);
	}

	private _loadAgents(): void {
		let raw = this.storageService.get(this.agentsStorageKey, StorageScope.PROFILE);
		if (!raw && this.activeUserEmail) {
			const legacyKey = `${STORAGE_KEY}:google:Aimery Wei (${this.activeUserEmail})`;
			let legacyRaw = this.storageService.get(legacyKey, StorageScope.PROFILE);
			if (!legacyRaw) {
				const allKeys = this.storageService.keys(StorageScope.PROFILE, StorageTarget.USER);
				const matchedKey = allKeys.find(k => k.startsWith(`${STORAGE_KEY}:`) && k.includes(this.activeUserEmail));
				if (matchedKey) {
					legacyRaw = this.storageService.get(matchedKey, StorageScope.PROFILE);
				}
			}
			if (legacyRaw) {
				raw = legacyRaw;
				this.storageService.store(this.agentsStorageKey, raw, StorageScope.PROFILE, StorageTarget.USER);
			}
		}

		if (raw) {
			try {
				const parsed = JSON.parse(raw) as Array<IAgentItem & { modelName?: string }>;
				// Keep only real agents created by user that have a physical folderPath on disk
				this._agents = parsed.filter(a => !!a.folderPath).map(a => {
					// Migration of legacy agent model representation
					if (!a.model && a.modelName) {
						a.model = {
							providerId: a.modelName.includes('gpt') ? 'openai' : a.modelName.includes('claude') ? 'anthropic' : 'gemini',
							modelId: a.modelName
						};
						delete a.modelName;
					}
					return a as IAgentItem;
				});
				this._saveAgents();
				return;
			} catch (e) {
				console.error('Failed to parse stored agents', e);
			}
		}

		this._agents = [];
	}

	private _saveAgents(): void {
		this.storageService.store(
			this.agentsStorageKey,
			JSON.stringify(this._agents),
			StorageScope.PROFILE,
			StorageTarget.USER
		);
	}

	private _enrichAgent(a: IAgentItem): IAgentItem {
		if (!a.folderPath) {
			return a;
		}
		const folderBasename = a.folderPath.split(/[\\/]/).filter(Boolean).pop() || a.name;
		const snap = this.entityPersistenceService.getSnapshot(URI.file(a.folderPath));
		const resolvedTicketId = a.ticketId || snap?.ticketId || folderBasename;
		const resolvedTitle = a.title || snap?.title || a.name;
		return {
			...a,
			name: resolvedTitle,
			title: resolvedTitle,
			ticketId: resolvedTicketId,
			role: snap?.description || a.role
		};
	}

	async getAgents(): Promise<IAgentItem[]> {
		await this.activeUserInitPromise;
		return this._agents.map(a => this._enrichAgent(a));
	}

	async getAgentsByScope(scopeType: AgentScopeType, scopeId?: string): Promise<IAgentItem[]> {
		await this.activeUserInitPromise;
		return this._agents
			.filter(a => a.scopeType === scopeType && (!scopeId || a.scopeId === scopeId))
			.map(a => this._enrichAgent(a));
	}

	async getAgent(id: string): Promise<IAgentItem | undefined> {
		const found = this._agents.find(a => a.id === id);
		return found ? this._enrichAgent(found) : undefined;
	}

	async addAgent(agentData: Omit<IAgentItem, 'id' | 'createdAt' | 'updatedAt'>, targetParentUri?: URI): Promise<IAgentItem> {
		const newAgent: IAgentItem = {
			...agentData,
			name: agentData.title || agentData.name,
			title: agentData.title || agentData.name,
			model: agentData.model || { ...(getGlobalDefaultModel() || { providerId: 'gemini', modelId: 'gemini-2.5-flash' }) },
			id: generateUuid(),
			createdAt: Date.now(),
			updatedAt: Date.now()
		};

		// Only write physical 4-MD files if folderPath was not already created by createResourceUnderWorkspace
		if (!newAgent.folderPath) {
			let parentUri = targetParentUri;
			if (!parentUri) {
				const activeFolder = this.workspaceContextService.getWorkspace().folders[0];
				if (activeFolder) {
					parentUri = activeFolder.uri;
				}
			}

			if (parentUri) {
				try {
					const entityFolderName = newAgent.ticketId || newAgent.name;
					const folderUri = await this.entityPersistenceService.writeEntity4MDFiles({
						entityUri: parentUri.toString(),
						entityName: entityFolderName,
						title: newAgent.title || newAgent.name,
						entityType: 'agent',
						ownerAccount: this.activeUserEmail || 'unauthenticated',
						description: newAgent.role,
						systemPrompt: newAgent.systemPrompt,
						role: newAgent.role,
						modelName: newAgent.model?.modelId || resolveDefaultModelId(newAgent.model?.providerId, 'gemini-2.5-flash'),
						avatarIcon: newAgent.avatarIcon,
						scopeType: newAgent.scopeType,
						scopeId: newAgent.scopeId,
						scopeName: newAgent.scopeName
					}, parentUri, true);
					newAgent.folderPath = folderUri.fsPath;
					if (!newAgent.ticketId) {
						newAgent.ticketId = folderUri.path.split('/').filter(Boolean).pop() || newAgent.name;
					}
				} catch (err) {
					console.error('Failed to create agent 4-MD folder via persistence engine', err);
				}
			}
		} else if (!newAgent.ticketId) {
			newAgent.ticketId = newAgent.folderPath.split(/[\\/]/).filter(Boolean).pop() || newAgent.name;
		}

		// Dedup by folderPath if already registered
		if (newAgent.folderPath) {
			const existingIdx = this._agents.findIndex(a => a.folderPath === newAgent.folderPath);
			if (existingIdx !== -1) {
				newAgent.id = this._agents[existingIdx].id;
				this._agents[existingIdx] = newAgent;
				this._saveAgents();
				this._onDidChangeAgents.fire();
				return this._enrichAgent(newAgent);
			}
		}

		this._agents.push(newAgent);
		this._saveAgents();
		this._onDidChangeAgents.fire();
		return this._enrichAgent(newAgent);
	}

	async updateAgent(updated: IAgentItem): Promise<void> {
		const idx = this._agents.findIndex(a => a.id === updated.id);
		if (idx !== -1) {
			const before = this._enrichAgent(this._agents[idx]);
			const folderBasename = updated.folderPath ? updated.folderPath.split(/[\\/]/).filter(Boolean).pop() : undefined;
			const resolvedTicketId = updated.ticketId || this._agents[idx].ticketId || folderBasename || updated.name;
			const resolvedTitle = updated.title || updated.name;
			this._agents[idx] = {
				...updated,
				name: resolvedTitle,
				title: resolvedTitle,
				ticketId: resolvedTicketId,
				updatedAt: Date.now()
			};

			// Sync changes to physical 4-MD files if folderPath exists
			if (updated.folderPath) {
				try {
					const folderUri = URI.file(updated.folderPath);
					// UI-101: only the fields that changed are written, line by line; every other line of the agent's
					// files is kept (regenerating the files lost AI Model / AI Provider / Agent Role, relations, Status, ...)
					const edit = agentRegistryEditOf(before, { ...updated, title: resolvedTitle });
					const patched = await writeAgentRegistryEdit(this.fileService, folderUri, edit, 'User');
					if (!patched) {
						// No ticket files yet: create them
						await this.entityPersistenceService.writeEntity4MDFiles({
							entityUri: folderUri.toString(),
							entityName: resolvedTicketId,
							title: resolvedTitle,
							entityType: 'agent',
							ownerAccount: this.activeUserEmail || 'unauthenticated',
							description: updated.role,
							systemPrompt: updated.systemPrompt,
							role: updated.role,
							modelName: updated.model?.modelId || resolveDefaultModelId(updated.model?.providerId, 'gemini-2.5-flash'),
							avatarIcon: updated.avatarIcon,
							scopeType: updated.scopeType,
							scopeId: updated.scopeId,
							scopeName: updated.scopeName
						}, folderUri, false);
					}
				} catch (err) {
					console.error('Failed to update agent 4-MD files', err);
				}
			}

			this._saveAgents();
			this._onDidChangeAgents.fire();
		}
	}

	async updateAgentProfile(folderPath: string, patch: IAgentProfilePatch): Promise<boolean> {
		await this.activeUserInitPromise;
		const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
		const idx = this._agents.findIndex(a => !!a.folderPath && norm(a.folderPath) === norm(folderPath));
		if (idx === -1) {
			return false;
		}
		const cur = this._agents[idx];
		this._agents[idx] = {
			...cur,
			...(patch.model ? { model: { providerId: patch.model.providerId, modelId: patch.model.modelId, credentialId: patch.model.credentialId ?? (patch.model.providerId === cur.model?.providerId ? cur.model?.credentialId : undefined) } } : {}),
			...(patch.role !== undefined ? { role: patch.role } : {}),
			...(patch.systemPrompt !== undefined ? { systemPrompt: patch.systemPrompt } : {}),
			updatedAt: Date.now()
		};
		this._saveAgents();
		this._onDidChangeAgents.fire();
		return true;
	}

	async removeAgent(id: string): Promise<void> {
		const idx = this._agents.findIndex(a => a.id === id);
		if (idx !== -1) {
			const agent = this._agents[idx];
			if (agent.folderPath) {
				await this.entityPersistenceService.removeSnapshot(agent.folderPath);
			}
			this._agents.splice(idx, 1);
			this._saveAgents();
			this._onDidChangeAgents.fire();
		}
	}

	async ensureAgentFolder(id: string): Promise<URI | undefined> {
		const agent = await this.getAgent(id);
		if (!agent) {
			return undefined;
		}
		if (agent.folderPath) {
			const uri = URI.file(agent.folderPath);
			if (await this.fileService.exists(uri)) {
				return uri;
			}
		}
		return undefined;
	}

	async assignTaskToAgent(agentId: string, taskTitle: string, taskDescription = ''): Promise<void> {
		const agent = await this.getAgent(agentId);
		if (!agent) {
			return;
		}

		agent.status = 'busy';
		agent.updatedAt = Date.now();
		await this.updateAgent(agent);

		// Append to work_log.md inside .agents system metadata dir if folderPath exists
		if (agent.folderPath) {
			try {
				let workLogUri = URI.file(`${agent.folderPath}/.agents/work_log.md`);
				if (!await this.fileService.exists(workLogUri)) {
					workLogUri = URI.file(`${agent.folderPath}/work_log.md`);
				}

				if (await this.fileService.exists(workLogUri)) {
					const dateFormatted = new Date().toISOString().slice(0, 19).replace('T', ' ');
					const logEntry = `\n## ${dateFormatted} - Task Assigned\n\n### Task Title\n\n${taskTitle}\n\n### Task Details\n\n${taskDescription || 'No details provided'}\n\n### Status\n\nTask dispatched to Agent '${agent.name}'. Processing...\n`;

					const existingContent = (await this.fileService.readFile(workLogUri)).value.toString();
					await this.fileService.writeFile(workLogUri, VSBuffer.fromString(existingContent + logEntry));
				}
			} catch (err) {
				console.error('Failed to log task assignment in agent work_log.md', err);
			}
		}

		this._onDidChangeAgents.fire();
	}
}
