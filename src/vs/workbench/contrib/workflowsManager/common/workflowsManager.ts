/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';

/**
 * A workflow the user opened that is not in a managed workspace. CI-241: only `uri` is stored; the name, description
 * and workspace shown in the list are read from the workflow ticket's files (the other fields are ignored).
 */
export interface ISavedWorkflowRecord {
	uri: string; // Workflow directory URI string
	name?: string;
	description?: string;
	belongsToWorkspaceUri?: string;
	belongsToWorkspaceName?: string;
	createdAt?: string;
}

export interface IWorkflowItem {
	id: string; // Workflow directory URI string
	name: string;
	ticketId?: string;
	title?: string;
	description?: string;
	createdAt: string;
	ownerAccount?: string;
	belongsToWorkspaceUri?: string;
	belongsToWorkspaceName?: string;
	isMissing: boolean;
	missingReason?: string;
}

export const IWorkflowsManagerService = createDecorator<IWorkflowsManagerService>('workflowsManagerService');

export interface IWorkflowsManagerService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeWorkflows: Event<void>;
	readonly onDidExpandPane: Event<string>;

	notifyPaneExpanded(paneId: string): void;
	getWorkflows(): Promise<IWorkflowItem[]>;
	getWorkflowsByWorkspace(workspaceUri: URI): Promise<IWorkflowItem[]>;
	saveWorkflow(record: ISavedWorkflowRecord): Promise<void>;
	removeSavedWorkflow(uri: URI | string): Promise<void>;
	deleteWorkflow(id: string): Promise<void>;
	refresh(): void;
}
