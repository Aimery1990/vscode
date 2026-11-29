/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { findTicketsUsingTemplate, ITicketUsingTemplate } from '../../workspacesExplorer/browser/ticketTemplateUpdate.js';
import { runTemplateUpdateFlow } from '../../workspacesExplorer/browser/ticketTemplateUpdateFlow.js';
import { describeTemplateStep, findLiveTemplate, hashTemplateFields, normalizeTemplateFields, templateUpdateSteps } from '../common/templateSnapshot.js';

/*
 * CI-83: the template designer's "Tickets using this template": lists the tickets of the current workspaces (the
 * workspaces the app knows, the same scope a template save mirrors to) whose snapshot is an older version of the
 * template; the person picks a batch and confirms the changes component by component once for the whole batch.
 */

export interface ITemplateTicketsUpdateDeps {
	readonly fileService: IFileService;
	readonly quickInputService: IQuickInputService;
	readonly notificationService: INotificationService;
	readonly dialogService: IDialogService;
	readonly workspacesExplorerService: IWorkspacesExplorerService;
	readonly globalTemplateDir: URI;
}

interface ITicketPick extends IQuickPickItem {
	readonly ticket: ITicketUsingTemplate;
}

/**
 * Lists the tickets on an older version, lets the person pick a batch, then runs the component-by-component
 * confirmation once for the whole batch. Returns the number of updated tickets.
 */
export async function showTicketsUsingTemplate(deps: ITemplateTicketsUpdateDeps, templateId: string, templateName: string): Promise<number> {
	const roots = (await deps.workspacesExplorerService.getWorkspaces()).map(w => w.uri);
	const tickets = await findTicketsUsingTemplate(deps.fileService, roots, templateId);
	const live = await findLiveTemplate(deps.fileService, deps.globalTemplateDir, roots[0], templateId);
	if (!live) {
		deps.notificationService.warn(`Template "${templateName}" was not found.`);
		return 0;
	}
	const liveFields = normalizeTemplateFields(live);
	const liveHash = hashTemplateFields(liveFields);
	const picks: ITicketPick[] = [];
	for (const ticket of tickets) {
		if (ticket.snapshot.hash === liveHash) {
			continue;
		}
		const steps = templateUpdateSteps(ticket.snapshot.fields, liveFields);
		picks.push({
			label: ticket.ticketId,
			description: ticket.title,
			detail: steps.length ? `${steps.length} changed component${steps.length === 1 ? '' : 's'}: ${steps.slice(0, 3).map(describeTemplateStep).join('; ')}${steps.length > 3 ? '; …' : ''}` : 'Component order changed',
			picked: true,
			ticket
		});
	}
	if (picks.length === 0) {
		deps.notificationService.info(`Tickets using template "${templateName}": ${tickets.length} in the current workspaces, all on the latest template.`);
		return 0;
	}
	const selected = await deps.quickInputService.pick(picks, {
		canPickMany: true,
		title: `Tickets using template "${templateName}" (${picks.length} of ${tickets.length} on an older version)`,
		placeHolder: 'Pick the tickets to update to the latest template'
	});
	if (!selected || selected.length === 0) {
		return 0;
	}
	const result = await runTemplateUpdateFlow(
		{ fileService: deps.fileService, dialogService: deps.dialogService, notificationService: deps.notificationService },
		selected.map(p => ({ folder: p.ticket.folder, ticketId: p.ticket.ticketId, snapshot: p.ticket.snapshot })),
		live
	);
	return result.updated.length;
}
