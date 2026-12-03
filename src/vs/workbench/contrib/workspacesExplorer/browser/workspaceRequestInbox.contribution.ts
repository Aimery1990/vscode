/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkspacesExplorerService, PROCESS_WORKSPACE_REQUESTS_COMMAND_ID, REFRESH_WORKSPACES_COMMAND_ID, WORKSPACE_PANE_VIEW_ID } from '../common/workspacesExplorer.js';
import { IWorkspaceRequestRecord } from '../common/workspaceRequests.js';
import { IWorkspaceRequestInboxService, WorkspaceRequestInboxService } from './workspaceRequestInbox.js';

// CI-113: the workspace request inbox (`<global folder>/workspace_requests`)
registerSingleton(IWorkspaceRequestInboxService, WorkspaceRequestInboxService, InstantiationType.Delayed);

/** Starts the inbox after the window is restored: pending requests are handled once the signed-in account's list is loaded. */
class WorkspaceRequestInboxContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.workspaceRequestInbox';

	constructor(@IWorkspaceRequestInboxService inboxService: IWorkspaceRequestInboxService) {
		super();
		inboxService.start();
	}
}
registerWorkbenchContribution2(WorkspaceRequestInboxContribution.ID, WorkspaceRequestInboxContribution, WorkbenchPhase.AfterRestored);

registerAction2(class ProcessWorkspaceRequestsAction extends Action2 {
	constructor() {
		super({
			id: PROCESS_WORKSPACE_REQUESTS_COMMAND_ID,
			title: localize2('processWorkspaceRequests', "Add Requested Workspaces"),
			tooltip: localize('processWorkspaceRequestsTooltip', "Add the workspaces that scripts or AI agents asked for (files in the workspace_requests folder of the AnyAgent global folder)"),
			category: localize2('anyAgentCategory', "AnyAgent"),
			f1: true
		});
	}

	/** Returns the records of the handled requests (for scripts and tests). */
	async run(accessor: ServicesAccessor): Promise<readonly IWorkspaceRequestRecord[]> {
		return accessor.get(IWorkspaceRequestInboxService).processPending('refresh');
	}
});

registerAction2(class RefreshWorkspacesAction extends Action2 {
	constructor() {
		super({
			id: REFRESH_WORKSPACES_COMMAND_ID,
			title: localize2('refreshWorkspaces', "Refresh Workspaces"),
			tooltip: localize('refreshWorkspacesTooltip', "Reload the workspace list and trees, and add the workspaces that scripts or AI agents asked for"),
			category: localize2('anyAgentCategory', "AnyAgent"),
			icon: Codicon.refresh,
			f1: true,
			menu: {
				id: MenuId.ViewTitle,
				when: ContextKeyExpr.equals('view', WORKSPACE_PANE_VIEW_ID),
				group: 'navigation',
				order: 4
			}
		});
	}

	async run(accessor: ServicesAccessor): Promise<readonly IWorkspaceRequestRecord[]> {
		const inboxService = accessor.get(IWorkspaceRequestInboxService);
		const workspacesExplorerService = accessor.get(IWorkspacesExplorerService);
		workspacesExplorerService.refreshCaches();
		return inboxService.processPending('refresh');
	}
});
