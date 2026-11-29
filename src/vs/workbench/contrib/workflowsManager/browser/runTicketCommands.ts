/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { describeRunProgress, describeRunWithChildrenSummary } from '../common/ticketRunWithChildren.js';
import { IRunCompletionStatusDeps } from './runCompletionStatus.js';
import { executeRunPlan, prepareRunWithChildren } from './runTicketWithChildren.js';
import { showRunWithChildrenDialog } from './runWithChildrenDialog.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ITicketWorkflowRuntimeService } from './ticketWorkflowRuntime.js';
import { describeTicketRunForTool, summarizeTicketRunForTool } from './tools/workflowTools.js';

/**
 * CI-75: the Workspaces tree's ticket context menu items "Run Ticket" and "Run Ticket and Its Children". Both run as
 * the User (recorded in last_run.json), like the Run button on the ticket page.
 */

export const RUN_TICKET_COMMAND_ID = 'anyagent.workspacesExplorer.runTicket';
export const RUN_TICKET_WITH_CHILDREN_COMMAND_ID = 'anyagent.workspacesExplorer.runTicketWithChildren';

function depsOf(accessor: ServicesAccessor): IRunCompletionStatusDeps {
	return {
		fileService: accessor.get(IFileService),
		workspacesExplorerService: accessor.get(IWorkspacesExplorerService),
		customModulesService: accessor.get(ICustomModulesService),
		logService: accessor.get(ILogService)
	};
}

function toUri(arg: unknown): URI | undefined {
	if (URI.isUri(arg)) {
		return arg;
	}
	return typeof arg === 'string' && arg ? URI.parse(arg) : undefined;
}

async function workspaceOf(deps: IRunCompletionStatusDeps, folder: URI): Promise<URI> {
	try {
		return await deps.workspacesExplorerService.findWorkspaceRootUri(folder);
	} catch {
		return URI.joinPath(folder, '..');
	}
}

registerAction2(class RunTicketFromTreeAction extends Action2 {
	constructor() {
		super({ id: RUN_TICKET_COMMAND_ID, title: localize2('anyagent.runTicket', "Run Ticket"), f1: false });
	}

	async run(accessor: ServicesAccessor, folderArg: unknown, label?: string): Promise<void> {
		const folder = toUri(folderArg);
		if (!folder) {
			return;
		}
		const deps = depsOf(accessor);
		const runtime = accessor.get(ITicketWorkflowRuntimeService);
		const notifications = accessor.get(INotificationService);
		const name = label || folder.path.split('/').filter(Boolean).pop() || 'ticket';
		notifications.info(`Running Ticket '${name}'...`);
		const result = await runtime.runTicket({ workspaceUri: await workspaceOf(deps, folder), ticketIdOrPath: folder.toString(), runBy: 'User' });
		const summary = summarizeTicketRunForTool({ ...result, ticketId: result.ticketId || name }, 'User');
		notifications.notify({ severity: result.success ? Severity.Info : Severity.Warning, message: describeTicketRunForTool(summary) });
	}
});

registerAction2(class RunTicketWithChildrenAction extends Action2 {
	constructor() {
		super({ id: RUN_TICKET_WITH_CHILDREN_COMMAND_ID, title: localize2('anyagent.runTicketWithChildren', "Run Ticket and Its Children"), f1: false });
	}

	async run(accessor: ServicesAccessor, folderArg: unknown, label?: string): Promise<void> {
		const folder = toUri(folderArg);
		if (!folder) {
			return;
		}
		const deps = depsOf(accessor);
		const runtime = accessor.get(ITicketWorkflowRuntimeService);
		const notifications = accessor.get(INotificationService);
		const progressService = accessor.get(IProgressService);
		const layoutService = accessor.get(ILayoutService);
		const name = label || folder.path.split('/').filter(Boolean).pop() || 'ticket';
		const cts = new CancellationTokenSource();
		try {
			// the confirmation panel first: nothing runs until Run is clicked
			const prepared = await prepareRunWithChildren(deps, folder);
			const plan = await showRunWithChildrenDialog(prepared, layoutService.activeContainer);
			if (!plan) {
				return;
			}
			const workspaceUri = await workspaceOf(deps, folder);
			const summary = await progressService.withProgress({
				location: ProgressLocation.Notification,
				title: `Run ${name} and its children`,
				cancellable: true
			}, async progress => executeRunPlan(runtime, deps, prepared.tree.id, plan, {
				workspaceUri,
				folder,
				runBy: 'User',
				isCancelled: () => cts.token.isCancellationRequested,
				onProgress: (index, total, id) => progress.report({ message: describeRunProgress(index, total, id) })
			}), () => cts.cancel());
			notifications.notify({ severity: summary.failed.length > 0 ? Severity.Warning : Severity.Info, message: describeRunWithChildrenSummary(summary) });
		} catch (err) {
			notifications.error(`Run Ticket and Its Children failed: ${(err as Error | undefined)?.message || err}`);
		} finally {
			cts.dispose();
		}
	}
});
