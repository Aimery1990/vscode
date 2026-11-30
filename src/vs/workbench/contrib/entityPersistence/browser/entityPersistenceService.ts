/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IEntityPersistenceService, IBaseEntitySnapshot } from '../common/entityPersistence.js';
import { AuthenticationSession, AuthenticationSessionAccount, IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { dirname } from '../../../../base/common/resources.js';
import { FREESTYLE_TYPE_DEFINITION, FREESTYLE_TYPE_PROMPT } from '../../customModules/common/freestyleTicket.js';
import { SUB_WORKFLOW_TYPE_DEFINITION, SUB_WORKFLOW_TYPE_PROMPT } from '../../customModules/common/subWorkflowType.js';
import { getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { createTemplateSnapshot, isSnapshotTicketType, templateSnapshotUri, writeTemplateSnapshot } from '../../customModules/common/templateSnapshot.js';
import { templateForNewTicket } from '../../customModules/common/templateVersions.js';
import { DEFAULT_WORKSPACE_STATUSES, DEFAULT_WORKSPACE_STATUS_MAPPING } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { normalizeTicketLabels } from '../../workspacesExplorer/common/ticketLabels.js';
import { TicketChangeActorInput } from '../../workspacesExplorer/common/ticketChangeLog.js';
import { writeTicketFile } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { formatTicketDescriptionValue } from '../../workspacesExplorer/common/ticketDescription.js';
import { assertAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';

const SNAPSHOTS_STORAGE_KEY = 'anyagent.entityPersistence.snapshots';
export const SYSTEM_CONFIG_DIR_NAME = '.agents';

export class EntityPersistenceService extends Disposable implements IEntityPersistenceService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeSnapshots = this._register(new Emitter<void>());
	readonly onDidChangeSnapshots: Event<void> = this._onDidChangeSnapshots.event;

	private activeUserEmail: string = '';
	private readonly _memorySnapshots = new Map<string, IBaseEntitySnapshot>();

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService
	) {
		super();

		// Clean up any legacy snapshot keys from storageService to ensure no phantom cache remains in SQLite
		try {
			this.storageService.remove(this.snapshotsStorageKey, StorageScope.PROFILE);
			this.storageService.remove(`${SNAPSHOTS_STORAGE_KEY}:unauthenticated`, StorageScope.PROFILE);
		} catch {
			// ignore cleanup error
		}

		this._register(this.authenticationService.onDidChangeSessions(async () => {
			await this.updateActiveUser();
		}));

		this._register(this.authenticationService.onDidRegisterAuthenticationProvider(async () => {
			await this.updateActiveUser();
		}));

		this.updateActiveUser();
	}

	private async updateActiveUser(): Promise<void> {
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
					const sessions = await Promise.race([sessionsPromise, timeoutPromise]);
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
			const activeResult = results.find(r => r !== null && r !== undefined);
			let newUserIdentifier = '';

			if (activeResult) {
				// Some providers attach an `email` to the account at runtime.
				const account: AuthenticationSessionAccount & { readonly email?: string } = activeResult.session.account;
				const label = account.label || account.email || '';
				const match = label.match(/\(([^)]+)\)/);
				newUserIdentifier = (match ? match[1] : label).trim().toLowerCase();
			}

			if (newUserIdentifier !== this.activeUserEmail) {
				this.activeUserEmail = newUserIdentifier;
				this._onDidChangeSnapshots.fire();
			}
		} catch (err) {
			console.error('Failed to update active user in EntityPersistenceService:', err);
		}
	}

	private get snapshotsStorageKey(): string {
		return `${SNAPSHOTS_STORAGE_KEY}:${this.activeUserEmail || 'unauthenticated'}`;
	}

	private normalizeUriString(uri: URI | string): string {
		const str = typeof uri === 'string' ? uri : uri.toString();
		return str.replace(/\/+$/, '');
	}

	async saveSnapshot(snapshot: IBaseEntitySnapshot): Promise<void> {
		const key = this.normalizeUriString(snapshot.entityUri);
		const prev = this._memorySnapshots.get(key) || this._memorySnapshots.get(key.toLowerCase());
		const next: IBaseEntitySnapshot = {
			...snapshot,
			entityUri: key
		};
		this._memorySnapshots.set(key, next);

		const isTreeMetadataChanged = !prev ||
			prev.entityName !== next.entityName ||
			prev.title !== next.title ||
			prev.ticketId !== next.ticketId ||
			prev.workspaceId !== next.workspaceId ||
			prev.entityType !== next.entityType ||
			prev.entityCode !== next.entityCode ||
			prev.status !== next.status ||
			prev.ownerAccount !== next.ownerAccount ||
			prev.belongsToWorkspaceUri !== next.belongsToWorkspaceUri;

		if (isTreeMetadataChanged) {
			this._onDidChangeSnapshots.fire();
		}
	}

	getSnapshot(uri: URI | string): IBaseEntitySnapshot | undefined {
		const key = this.normalizeUriString(uri);
		return this._memorySnapshots.get(key) || this._memorySnapshots.get(key.toLowerCase());
	}

	getAllSnapshots(): IBaseEntitySnapshot[] {
		return Array.from(this._memorySnapshots.values());
	}

	async removeSnapshot(uri: URI | string): Promise<void> {
		const key = this.normalizeUriString(uri);
		this._memorySnapshots.delete(key);
		this._memorySnapshots.delete(key.toLowerCase());
		this._onDidChangeSnapshots.fire();
	}

	private async getSystemConfigDirUri(targetUri: URI): Promise<URI> {
		const agentsUri = URI.joinPath(targetUri, SYSTEM_CONFIG_DIR_NAME);
		const anyagentUri = URI.joinPath(targetUri, '.anyagent');
		const dunderUri = URI.joinPath(targetUri, '__agent__');

		if (await this.fileService.exists(anyagentUri)) { return anyagentUri; }
		if (await this.fileService.exists(dunderUri)) { return dunderUri; }

		return agentsUri;
	}

	private async migrateLegacyEntityFilesIfNeeded(targetUri: URI): Promise<URI> {
		const configDir = await this.getSystemConfigDirUri(targetUri);
		if (!await this.fileService.exists(configDir)) {
			try {
				await this.fileService.createFolder(configDir);
			} catch {
				// ignore
			}
		}

		const legacyFiles = [
			'workspace.md', 'job.md', 'project.md', 'task.md', 'agent.md', 'workflow.md',
			'case.md', 'issue.md', 'analysis.md', 'instruction.md', 'README.md', 'work_log.md', 'worklog.md', 'tickets.md'
		];

		for (const fileName of legacyFiles) {
			const oldUri = URI.joinPath(targetUri, fileName);
			const newUri = URI.joinPath(configDir, fileName);
			if (await this.fileService.exists(oldUri) && !await this.fileService.exists(newUri)) {
				try {
					await this.fileService.move(oldUri, newUri, true);
				} catch {
					// ignore
				}
			}
		}

		return configDir;
	}

	async writeEntity4MDFiles(snapshot: IBaseEntitySnapshot, targetFolderUri: URI, isNewFolder = false, actor?: TicketChangeActorInput): Promise<URI> {
		// UI-40: nothing is created before the signed-in account is confirmed
		assertAnyAgentWriteAllowed();
		const folderName = snapshot.entityName.replace(/[^a-zA-Z0-9_-]/g, '-');
		const type = snapshot.entityType;
		const entityFolderUri = isNewFolder ? URI.joinPath(targetFolderUri, folderName) : targetFolderUri;

		if (!await this.fileService.exists(entityFolderUri)) {
			await this.fileService.createFolder(entityFolderUri);
		}

		const configDir = await this.migrateLegacyEntityFilesIfNeeded(entityFolderUri);
		const dateTimeFormatted = snapshot.createdAt || this.getFormattedDateTime();
		const ownerAccount = (snapshot.ownerAccount && snapshot.ownerAccount !== 'unauthenticated')
			? snapshot.ownerAccount
			: (this.activeUserEmail || 'unauthenticated');
		snapshot.ownerAccount = ownerAccount;
		const description = snapshot.description || `${type} description`;

		const mainMdFileName = 'ticket.md';
		const mainMdUri = URI.joinPath(configDir, mainMdFileName);
		const instructionUri = URI.joinPath(configDir, 'instruction.md');
		const readmeUri = URI.joinPath(configDir, 'README.md');
		const workLogUri = URI.joinPath(configDir, 'worklog.md');

		const getRelativePath = (uri: URI, baseUri: URI): string => {
			const uriPath = uri.path;
			const basePath = baseUri.path;
			if (uriPath.startsWith(basePath)) {
				let rel = uriPath.substring(basePath.length);
				if (rel.startsWith('/')) { rel = rel.substring(1); }
				return rel;
			}
			return uriPath;
		};

		const baseUri = URI.parse(snapshot.belongsToWorkspaceUri || targetFolderUri.toString());
		const parentUri = isNewFolder ? targetFolderUri : dirname(entityFolderUri);
		const parentRelPath = getRelativePath(parentUri, baseUri) || '.';

		const instructionRel = getRelativePath(instructionUri, baseUri);
		const readmeRel = getRelativePath(readmeUri, baseUri);
		const ticketRel = getRelativePath(mainMdUri, baseUri);
		const worklogRel = getRelativePath(workLogUri, baseUri);

		const builtInTypeDefs: Record<string, string> = {
			workspace: 'A Workspace is the top-level root environment and repository container.',
			job: 'A Job is a high-level goal-oriented operational workflow or container.',
			project: 'A Project represents a structured software project or sub-system.',
			task: 'A Task represents a specific, actionable unit of engineering work.',
			workflow: 'A Workflow coordinates automated execution nodes and AI pipelines.',
			case: 'A Case encapsulates specific test scenarios, verification runs, or business cases.',
			agent: 'An AI Agent represents an autonomous role-based assistant entity.',
			issue: 'An Issue tracks defects, bugs, and incident remediation items.',
			analysis: 'An Analysis stores diagnostic findings, telemetry, and architectural studies.',
			note: 'A Note stores unstructured research, memos, and knowledge-base items.',
			freestyle: FREESTYLE_TYPE_DEFINITION,
			sub_workflow: SUB_WORKFLOW_TYPE_DEFINITION,
			folder: 'A standard directory container for grouping items.',
			file: 'A standalone document or data asset.'
		};

		// Auto-materialize custom module YAML into target workspace .agents/entity_type/ if it exists globally
		if (snapshot.typeDefinition && snapshot.typeDefinition !== 'Built-in (System)' && snapshot.typeDefinition !== 'None') {
			const directYamlUri = URI.joinPath(baseUri, snapshot.typeDefinition);
			if (!await this.fileService.exists(directYamlUri)) {
				try {
					const filename = snapshot.typeDefinition.split('/').filter(Boolean).pop() || `${type}.yaml`;
					const globalYamlUri = URI.joinPath(getAnyAgentGlobalFolders(this.storageService, this.environmentService.userHome).entityType, filename);
					if (await this.fileService.exists(globalYamlUri)) {
						const parentDir = dirname(directYamlUri);
						if (!await this.fileService.exists(parentDir)) {
							await this.fileService.createFolder(parentDir);
						}
						await this.fileService.copy(globalYamlUri, directYamlUri, true);
					}
				} catch (err) {
					console.error('Failed to materialize custom type YAML to workspace:', err);
				}
			}
		}

		let customDefFromYaml: string | undefined;
		try {
			const yamlLocalUri = URI.joinPath(baseUri, '.agents', 'entity_type', `${type}.yaml`);
			const yamlLocalUriPlural = URI.joinPath(baseUri, '.agents', 'entity_types', `${type}.yaml`);
			if (await this.fileService.exists(yamlLocalUri)) {
				const yamlContent = (await this.fileService.readFile(yamlLocalUri)).value.toString();
				const descMatch = yamlContent.match(/^description:\s*(.+)$/m);
				if (descMatch && descMatch[1]) {
					customDefFromYaml = descMatch[1].trim();
				}
			} else if (await this.fileService.exists(yamlLocalUriPlural)) {
				const yamlContent = (await this.fileService.readFile(yamlLocalUriPlural)).value.toString();
				const descMatch = yamlContent.match(/^description:\s*(.+)$/m);
				if (descMatch && descMatch[1]) {
					customDefFromYaml = descMatch[1].trim();
				}
			}
		} catch { }

		const typeDefRaw = snapshot.typeDefinition;
		const validTypeDef = (typeof typeDefRaw === 'string' && typeDefRaw.trim() && typeDefRaw !== '[object Object]') ? typeDefRaw.trim() : undefined;
		const typeDefStr = validTypeDef || customDefFromYaml || builtInTypeDefs[type.toLowerCase()] || `${type.toUpperCase()} module entity definition.`;

		let workspaceId = snapshot.workspaceId;
		if (!workspaceId) {
			if (type === 'workspace') {
				const wsCode = snapshot.entityCode || (snapshot.entityName.length >= 3 ? snapshot.entityName.slice(0, 5).toUpperCase() : 'PRJ1');
				workspaceId = `${wsCode}-0000`;
			} else {
				try {
					const rootTicketUri = URI.joinPath(baseUri, '.agents', 'ticket.md');
					if (await this.fileService.exists(rootTicketUri)) {
						const rootContent = (await this.fileService.readFile(rootTicketUri)).value.toString();
						const wsIdMatch = rootContent.match(/-\s+\*\*Workspace\s+ID\*\*:\s*([^\n\r]+)/i);
						if (wsIdMatch && wsIdMatch[1] && wsIdMatch[1].trim() !== 'None') {
							workspaceId = wsIdMatch[1].trim();
						} else {
							const ticketCodeMatch = rootContent.match(/-\s+\*\*Ticket\s+Code\*\*:\s*([^\n\r]+)/i);
							if (ticketCodeMatch && ticketCodeMatch[1] && ticketCodeMatch[1].trim() !== 'None') {
								workspaceId = `${ticketCodeMatch[1].trim()}-0000`;
							}
						}
					}
				} catch { }
				if (!workspaceId && snapshot.entityCode) {
					workspaceId = `${snapshot.entityCode}-0000`;
				}
				if (!workspaceId) {
					workspaceId = 'None';
				}
			}
		}

		// Determine canonical ticket ID (For workspace root, ticket ID matches workspace ID)
		let ticketId = snapshot.entityName;
		if (type === 'workspace') {
			ticketId = (workspaceId && workspaceId !== 'None') ? workspaceId : snapshot.entityName;
		} else if (snapshot.ticketId) {
			ticketId = snapshot.ticketId;
		}

		// 1. Primary Entity MD (ticket.md)
		let mainMdContent = `# ${snapshot.entityName}\n\n## Overview\n\n`;
		mainMdContent += `- **Workspace ID**: ${workspaceId}\n`;
		mainMdContent += `- **Ticket ID**: ${ticketId}\n`;
		mainMdContent += `- **Ticket Type**: ${type}\n`;
		mainMdContent += `- **Type Definition**: ${typeDefStr}\n\n`;

		mainMdContent += `### Profile Data\n`;
		mainMdContent += `- **Created By**: User\n`;
		mainMdContent += `- **Owner Account**: ${ownerAccount}\n`;
		mainMdContent += `- **Created At**: ${dateTimeFormatted}\n`;
		mainMdContent += `- **Ticket Code**: ${snapshot.entityCode || 'None'}\n`;
		if (type === 'workspace' || (snapshot.customMetadata && (snapshot.customMetadata['Ticket Statuses'] || snapshot.customMetadata['Removed Status'] || snapshot.customMetadata['Status Mapping']))) {
			const statusesVal = (snapshot.customMetadata && snapshot.customMetadata['Ticket Statuses']) || DEFAULT_WORKSPACE_STATUSES.join(', ');
			const removedVal = (snapshot.customMetadata && snapshot.customMetadata['Removed Status']) || 'Removed';
			const mappingVal = (snapshot.customMetadata && snapshot.customMetadata['Status Mapping']) || JSON.stringify(DEFAULT_WORKSPACE_STATUS_MAPPING);
			mainMdContent += `- **Ticket Statuses**: ${statusesVal}\n`;
			mainMdContent += `- **Status Mapping**: ${mappingVal}\n`;
			mainMdContent += `- **Removed Status**: ${removedVal}\n`;
			if (snapshot.customMetadata && snapshot.customMetadata['Ticket Labels']) {
				mainMdContent += `- **Ticket Labels**: ${snapshot.customMetadata['Ticket Labels']}\n`;
			}
		}
		mainMdContent += `- **Last Updated At**: ${dateTimeFormatted}\n`;
		mainMdContent += `- **Last Updated By**: User\n\n`;

		mainMdContent += `### Self Defined Data (If any)\n`;
		const schemaRelPath = (validTypeDef && validTypeDef !== 'Built-in (System)' && validTypeDef !== 'None')
			? validTypeDef
			: ((snapshot.customMetadata && Object.keys(snapshot.customMetadata).length > 0) ? `.agents/entity_type/${type}.yaml` : 'None');
		if (schemaRelPath !== 'None' && snapshot.customMetadata && Object.keys(snapshot.customMetadata).length > 0) {
			mainMdContent += `- **Self Defined Data Structure**: ${schemaRelPath}\n`;
			mainMdContent += `- **Self Defined Data Value**:\n`;
			for (const [k, v] of Object.entries(snapshot.customMetadata)) {
				mainMdContent += `  - **${k}**: ${v}\n`;
			}
		} else {
			mainMdContent += `- **Self Defined Data Structure**: None\n`;
			mainMdContent += `- **Self Defined Data Value**: None\n`;
		}
		mainMdContent += `\n`;

		const statusStr = snapshot.status || 'Todo';
		const linkToStr = snapshot.linkTo || 'None';
		const linkedByStr = snapshot.linkedBy || 'None';

		mainMdContent += `- **Current AI Agent**: ${snapshot.assignedAgentName || 'None'}\n`;
		mainMdContent += `- **Status**: ${statusStr}\n`;
		mainMdContent += `- **Priority**: ${snapshot.priority || 'Medium'}\n`;
		const labelNames = normalizeTicketLabels(snapshot.labels || []);
		if (labelNames.length > 0) {
			mainMdContent += `- **Labels**: ${labelNames.join(', ')}\n`;
		}
		mainMdContent += `- **Parent Path**: ${parentRelPath}\n`;
		mainMdContent += `- **Ego MDs Paths**:\n`;
		mainMdContent += `  - [instruction.md](${instructionRel})\n`;
		mainMdContent += `  - [README.md](${readmeRel})\n`;
		mainMdContent += `  - [ticket.md](${ticketRel})\n`;
		mainMdContent += `  - [worklog.md](${worklogRel})\n\n`;

		mainMdContent += `### Link\n`;
		mainMdContent += `- **Link To**: ${linkToStr}\n`;
		mainMdContent += `- **Linked By**: ${linkedByStr}\n\n`;

		if (snapshot.git && (snapshot.git.remoteUrl || snapshot.git.branch)) {
			mainMdContent += `### Git Configuration\n`;
			mainMdContent += `- **Git Remote URL**: ${snapshot.git.remoteUrl || 'Inherited'}\n`;
			mainMdContent += `- **Git Branch**: ${snapshot.git.branch || 'main'}\n\n`;
		}

		if (snapshot.attachments && snapshot.attachments.length > 0) {
			mainMdContent += `### Attachments Links\n`;
			for (const att of snapshot.attachments) {
				const attName = att.split('/').filter(Boolean).pop() || att;
				mainMdContent += `- [${attName}](attachments/${attName})\n`;
			}
			mainMdContent += '\n';
		}
		await writeTicketFile(this.fileService, mainMdUri, mainMdContent, actor);

		let customPromptFromYaml: string | undefined;
		try {
			if (snapshot.typeDefinition && snapshot.typeDefinition !== 'Built-in (System)' && snapshot.typeDefinition !== 'None') {
				const directYamlUri = URI.joinPath(baseUri, snapshot.typeDefinition);
				if (await this.fileService.exists(directYamlUri)) {
					const yamlContent = (await this.fileService.readFile(directYamlUri)).value.toString();
					const promptMatch = yamlContent.match(/^prompt:\s*(.+)$/m);
					if (promptMatch && promptMatch[1]) {
						customPromptFromYaml = promptMatch[1].trim();
					}
				}
			}
			if (!customPromptFromYaml) {
				const yamlLocalUri = URI.joinPath(baseUri, '.agents', 'entity_type', `${type}.yaml`);
				const yamlLocalUriPlural = URI.joinPath(baseUri, '.agents', 'entity_types', `${type}.yaml`);
				if (await this.fileService.exists(yamlLocalUri)) {
					const yamlContent = (await this.fileService.readFile(yamlLocalUri)).value.toString();
					const promptMatch = yamlContent.match(/^prompt:\s*(.+)$/m);
					if (promptMatch && promptMatch[1]) {
						customPromptFromYaml = promptMatch[1].trim();
					}
				} else if (await this.fileService.exists(yamlLocalUriPlural)) {
					const yamlContent = (await this.fileService.readFile(yamlLocalUriPlural)).value.toString();
					const promptMatch = yamlContent.match(/^prompt:\s*(.+)$/m);
					if (promptMatch && promptMatch[1]) {
						customPromptFromYaml = promptMatch[1].trim();
					}
				}
			}
		} catch { }

		const builtInTypePrompts: Record<string, string> = {
			workspace: 'A workspace is the root environment container. Manage sub-entities, repository structure, and lifecycle.',
			job: 'A job represents a high-level goal-oriented operational workflow. Break down tasks and record progress.',
			project: 'A project coordinates architecture, modules, implementation code, and verification.',
			task: 'A task is an actionable unit of engineering work. Implement changes cleanly and verify.',
			workflow: 'A workflow executes automated nodes, transitions, and AI pipelines.',
			agent: 'An AI agent operates autonomously following role constraints and tools.',
			case: 'A case verifies business scenarios, validation runs, and test plans.',
			issue: 'An issue tracks defects, root causes, and remediation actions.',
			analysis: 'An analysis documents architectural telemetry, research, and diagnostic findings.',
			note: 'A note captures memos, references, and knowledge-base items.',
			freestyle: FREESTYLE_TYPE_PROMPT,
			sub_workflow: SUB_WORKFLOW_TYPE_PROMPT,
			folder: 'A standard directory container for grouping items.',
			file: 'A standalone document or data asset.'
		};

		const typePromptRaw = snapshot.typePrompt;
		const validSnapshotPrompt = (typeof typePromptRaw === 'string' && typePromptRaw.trim() && typePromptRaw !== '[object Object]') ? typePromptRaw.trim() : undefined;
		const typePromptStr = validSnapshotPrompt || customPromptFromYaml || builtInTypePrompts[type.toLowerCase()] || `${type.toUpperCase()} module processing guidelines.`;
		const ticketPromptRaw = snapshot.ticketPrompt || snapshot.agentRulePrompt;
		const ticketPromptStr = (typeof ticketPromptRaw === 'string' && ticketPromptRaw.trim() && ticketPromptRaw !== '[object Object]') ? ticketPromptRaw.trim() : 'None';

		// 2. instruction.md
		let instructionContent = `# Instruction - ${snapshot.entityName}\n\n## Overview\n\n`;
		instructionContent += `- **Workspace ID**: ${workspaceId}\n`;
		instructionContent += `- **Ticket ID**: ${ticketId}\n`;
		instructionContent += `- **Ticket Type**: ${type}\n`;
		instructionContent += `- **Ticket Type Prompt**: ${typePromptStr}\n`;
		instructionContent += `- **Ticket Prompt**: ${ticketPromptStr}\n`;
		instructionContent += `- **Parent Path**: ${parentRelPath}\n`;
		if (snapshot.git && (snapshot.git.remoteUrl || snapshot.git.branch)) {
			instructionContent += `- **Git Remote URL**: ${snapshot.git.remoteUrl || 'Inherited'}\n`;
			instructionContent += `- **Git Branch**: ${snapshot.git.branch || 'main'}\n`;
		}
		instructionContent += `- **Ego MDs Paths**:\n`;
		instructionContent += `  - [instruction.md](${instructionRel})\n`;
		instructionContent += `  - [README.md](${readmeRel})\n`;
		instructionContent += `  - [ticket.md](${ticketRel})\n`;
		instructionContent += `  - [worklog.md](${worklogRel})\n`;
		await writeTicketFile(this.fileService, instructionUri, instructionContent, actor);

		// 3. README.md
		let readmeContent = `# ${snapshot.entityName}\n\n`;
		readmeContent += `- **Workspace ID**: ${workspaceId}\n`;
		readmeContent += `- **Ticket ID**: ${ticketId}\n`;
		readmeContent += `- **Ticket Type**: ${type}\n`;
		readmeContent += `- **Title**: ${snapshot.title || snapshot.entityName}\n`;
		readmeContent += `- **Description**: ${formatTicketDescriptionValue(description)}\n`;
		readmeContent += `- **Parent Path**: ${parentRelPath}\n`;
		readmeContent += `- **Ego MDs Paths**:\n`;
		readmeContent += `  - [instruction.md](${instructionRel})\n`;
		readmeContent += `  - [README.md](${readmeRel})\n`;
		readmeContent += `  - [ticket.md](${ticketRel})\n`;
		readmeContent += `  - [worklog.md](${worklogRel})\n`;
		await writeTicketFile(this.fileService, readmeUri, readmeContent, actor);

		// 4. worklog.md
		if (!await this.fileService.exists(workLogUri)) {
			const fullLogDateTime = this.getFormattedDateTimeWithSecondsAndTz();
			let workLogContent = `# Work Log - ${snapshot.entityName}\n\n## Overview\n\n`;
			workLogContent += `- **Workspace ID**: ${workspaceId}\n`;
			workLogContent += `- **Ticket ID**: ${ticketId}\n`;
			workLogContent += `- **Ticket Type**: ${type}\n`;
			workLogContent += `- **Parent Path**: ${parentRelPath}\n`;
			workLogContent += `- **Ego MDs Paths**:\n`;
			workLogContent += `  - [instruction.md](${instructionRel})\n`;
			workLogContent += `  - [README.md](${readmeRel})\n`;
			workLogContent += `  - [ticket.md](${ticketRel})\n`;
			workLogContent += `  - [worklog.md](${worklogRel})\n\n`;
			workLogContent += `---\n\n`;
			workLogContent += `## ${fullLogDateTime}\n\n`;
			workLogContent += `- **Update Datetime**: ${fullLogDateTime}\n`;
			workLogContent += `- **Update By**: User\n\n`;
			workLogContent += `### User Request\n`;
			workLogContent += `Initialize standard 4-MD files for ${type} '${snapshot.entityName}'.\n\n`;
			workLogContent += `### Update Summary\n`;
			workLogContent += `Created standard ticket configuration and documentation files in .agents directory.\n\n`;
			workLogContent += `### Update Details\n`;
			workLogContent += `- Initialized \`ticket.md\` with standard entity metadata.\n`;
			workLogContent += `- Initialized \`instruction.md\` with execution prompts.\n`;
			workLogContent += `- Initialized \`README.md\` with ticket overview.\n`;
			workLogContent += `- Initialized \`worklog.md\` work log record.\n\n`;
			workLogContent += `### Update Conclusion\n`;
			workLogContent += `Standard 4-MD files initialized successfully.\n\n`;
			workLogContent += `### Commit\n`;
			workLogContent += `- **Repo**: None\n`;
			workLogContent += `- **Branch**: None\n`;
			workLogContent += `- **ID**: None\n`;
			workLogContent += `- **comment**: None\n`;
			workLogContent += `- **committed by**: None\n`;
			await this.fileService.writeFile(workLogUri, VSBuffer.fromString(workLogContent));
		}

		// 4.5. tickets.md (Preserve all 5 required Markdown files)
		const ticketsUri = URI.joinPath(configDir, 'tickets.md');
		if (!await this.fileService.exists(ticketsUri)) {
			let ticketsContent = `# Tickets - ${snapshot.entityName}\n\n## Overview\n\n`;
			ticketsContent += `- **Workspace ID**: ${workspaceId}\n`;
			ticketsContent += `- **Ticket ID**: ${ticketId}\n`;
			ticketsContent += `- **Ticket Type**: ${type}\n`;
			ticketsContent += `- **Parent Path**: ${parentRelPath}\n\n`;
			ticketsContent += `---\n\n## Sub Tickets\n\nNone\n`;
			await this.fileService.writeFile(ticketsUri, VSBuffer.fromString(ticketsContent));
		}

		// 4.6. Dedicated Worklogs/ directory
		const worklogsDirUri = URI.joinPath(configDir, 'Worklogs');
		if (!await this.fileService.exists(worklogsDirUri)) {
			await this.fileService.createFolder(worklogsDirUri);
		}

		// 5. If workflow, ensure workflow_flowchart.json exists and is intact
		if (type === 'workflow') {
			const flowchartUri = URI.joinPath(configDir, 'workflow_flowchart.json');
			if (!await this.fileService.exists(flowchartUri)) {
				let flowchartContent: string;
				if (snapshot.customMetadata && snapshot.customMetadata['flowchartJson']) {
					flowchartContent = snapshot.customMetadata['flowchartJson'];
				} else {
					const initialFlowchart = {
						nodes: [
							{
								id: 'start',
								type: 'circle',
								x: 80,
								y: 150,
								width: 64,
								height: 64,
								label: 'Start'
							},
							{
								id: 'step1',
								type: 'round-rect',
								x: 240,
								y: 142,
								width: 180,
								height: 80,
								label: '1. Process Pipeline'
							}
						],
						links: [
							{
								id: 'link1',
								from: 'start',
								to: 'step1',
								style: 'arrow-single',
								label: 'Proceed'
							}
						],
						routingMode: 'orthogonal'
					};
					flowchartContent = JSON.stringify(initialFlowchart, null, 2);
				}
				await this.fileService.writeFile(flowchartUri, VSBuffer.fromString(flowchartContent));
			}
		}

		// Also persist snapshot into SQLite engine
		await this.saveSnapshot({
			...snapshot,
			ticketId: ticketId,
			workspaceId: workspaceId !== 'None' ? workspaceId : undefined,
			entityUri: entityFolderUri.toString()
		});

		// CI-83: a ticket created from a template keeps a snapshot of the template's structure
		if (isNewFolder) {
			await this.writeTemplateSnapshotForNewTicket(entityFolderUri, type);
		}

		return entityFolderUri;
	}

	/** CI-83: writes `.agents/template_snapshot.json` of a new template ticket (never over an existing one). */
	private async writeTemplateSnapshotForNewTicket(ticketFolder: URI, type: string): Promise<void> {
		if (!isSnapshotTicketType(type)) {
			return;
		}
		try {
			if (await this.fileService.exists(templateSnapshotUri(ticketFolder))) {
				return;
			}
			const globalDir = getAnyAgentGlobalFolders(this.storageService, this.environmentService.userHome).entityType;
			// CI-84: the workspace's copy (else global); never asks: tickets are also created by workflows, AI tools, scripts
			const template = await templateForNewTicket(this.fileService, globalDir, ticketFolder, type);
			if (template) {
				await writeTemplateSnapshot(this.fileService, ticketFolder, createTemplateSnapshot(template, 'created'));
			}
		} catch (err) {
			console.error('Failed to write the template snapshot of the new ticket:', err);
		}
	}

	private getFormattedDateTime(): string {
		const now = new Date();
		const year = now.getFullYear();
		const month = String(now.getMonth() + 1).padStart(2, '0');
		const day = String(now.getDate()).padStart(2, '0');
		const hours = String(now.getHours()).padStart(2, '0');
		const minutes = String(now.getMinutes()).padStart(2, '0');
		return `${year}-${month}-${day} ${hours}:${minutes}`;
	}

	private getFormattedDateTimeWithSecondsAndTz(): string {
		const now = new Date();
		const pad = (n: number) => String(n).padStart(2, '0');
		const year = now.getFullYear();
		const month = pad(now.getMonth() + 1);
		const day = pad(now.getDate());
		const hours = pad(now.getHours());
		const minutes = pad(now.getMinutes());
		const seconds = pad(now.getSeconds());
		const tzOffset = -now.getTimezoneOffset();
		const tzSign = tzOffset >= 0 ? '+' : '-';
		const tzHours = pad(Math.floor(Math.abs(tzOffset) / 60));
		const tzMins = pad(Math.abs(tzOffset) % 60);
		return `${year}-${month}-${day} ${hours}:${minutes}:${seconds} ${tzSign}${tzHours}:${tzMins}`;
	}
}
