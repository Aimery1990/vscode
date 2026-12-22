/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { findTicketsUsingTemplate, ITicketUsingTemplate } from '../../workspacesExplorer/browser/ticketTemplateUpdate.js';
import { askNewTicketsChoice, runTemplateUpdateFlow } from '../../workspacesExplorer/browser/ticketTemplateUpdateFlow.js';
import {
	describeTemplateStep, findTemplateLocations, hashTemplateFields, normalizeTemplateFields, snapshotTemplateVersion, templateUpdateSteps, templateVersionOf, versionLabel
} from '../common/templateSnapshot.js';
import { workspaceLabelOf } from '../common/templateLocations.js';
import { describeAvailableVersion, groupByTemplateVersion, hasAvailableVersion, isSealedTicketStatus, ITemplateVersionGroup, knownTemplateVersions, listAvailableTemplateVersions, listGlobalTemplateVersions, stillNeedsReviewMessage } from '../common/templateVersions.js';

/*
 * CI-83: the template designer's "Tickets using this template": lists the tickets of the current workspaces (the
 * workspaces the app knows) whose snapshot is an older version of the template; the person picks a batch and confirms
 * the changes component by component once for the whole batch.
 *
 * CI-84: the tickets are grouped by their template version (snapshot `templateVersion`, or by hash for snapshots taken
 * before versions). The newest old version is reviewed first; each older group then waits ("3 tickets on v2 still need
 * review") and is reviewed with the same flow. After each group's choices: "Use these choices for new <Type> tickets
 * from now on?" (This workspace / All workspaces / Not now). Sealed tickets (Done, Removed, any terminal status) are
 * left out of the list and of every count. This is a secondary, manual tool: the main flow merges a newer global
 * version into the workspace's template and leaves tickets alone.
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

export interface IGroupedUpdateDeps {
	readonly fileService: IFileService;
	readonly dialogService: IDialogService;
	readonly notificationService: INotificationService;
	readonly globalTemplateDir: URI;
	readonly currentRoot: URI | undefined;
	readonly allRoots: readonly URI[];
}

export interface IGroupedUpdateResult {
	readonly updated: number;
	/** Keys of the groups that went through the flow, in order. */
	readonly reviewed: string[];
	/** Groups left for later. */
	readonly remaining: ITemplateVersionGroup<ITicketUsingTemplate>[];
}

/**
 * CI-84: reviews version groups newest first (the order {@link groupByTemplateVersion} gives). Before each older group the
 * person is told how many tickets still need review and starts it or leaves it for later. `askForNewTickets`: after
 * each group, ask whether new tickets use the choices (only when the target is the global template).
 */
export async function runGroupedTemplateUpdate(deps: IGroupedUpdateDeps, groups: readonly ITemplateVersionGroup<ITicketUsingTemplate>[], target: ICustomModule, askForNewTickets: boolean): Promise<IGroupedUpdateResult> {
	let updated = 0;
	const reviewed: string[] = [];
	for (let i = 0; i < groups.length; i++) {
		const group = groups[i];
		if (i > 0) {
			const { result: go } = await deps.dialogService.prompt<boolean>({
				type: 'info',
				message: stillNeedsReviewMessage(group),
				detail: `They are on an older version of "${target.name || target.id}". Review them now, component by component, the same way as before.`,
				buttons: [{ label: `Review ${group.label} now`, run: () => true }],
				cancelButton: { label: 'Later', run: () => false }
			});
			if (!go) {
				const remaining = groups.slice(i);
				deps.notificationService.info(remaining.map(stillNeedsReviewMessage).join(' '));
				return { updated, reviewed, remaining };
			}
		}
		const result = await runTemplateUpdateFlow(
			{ fileService: deps.fileService, dialogService: deps.dialogService, notificationService: deps.notificationService },
			group.items.map(t => ({ folder: t.folder, ticketId: t.ticketId, snapshot: t.snapshot })),
			target
		);
		if (result.cancelled) {
			const remaining = groups.slice(i);
			if (remaining.length > 1 || i > 0) {
				deps.notificationService.info(remaining.map(stillNeedsReviewMessage).join(' '));
			}
			return { updated, reviewed, remaining };
		}
		reviewed.push(group.key);
		updated += result.updated.length;
		if (askForNewTickets && result.decisions && result.baseFields) {
			await askNewTicketsChoice(deps, target, result.baseFields, result.decisions);
		}
	}
	return { updated, reviewed, remaining: [] };
}

/**
 * Lists the tickets on an older version (grouped by version), lets the person pick, then reviews the picked tickets
 * group by group. The target is the template this workspace uses (its copy, else the global one). Returns the number
 * of updated tickets.
 */
export async function showTicketsUsingTemplate(deps: ITemplateTicketsUpdateDeps, templateId: string, templateName: string, workspaceUri?: URI, chosenTarget?: ICustomModule, ticketRoots?: readonly URI[]): Promise<number> {
	const roots = (await deps.workspacesExplorerService.getWorkspaces()).map(w => w.uri);
	const currentRoot = workspaceUri ?? roots[0];
	const locations = await findTemplateLocations(deps.fileService, deps.globalTemplateDir, currentRoot, templateId);
	// CI-84: tickets are brought to the template this workspace uses (its copy, else the global one)
	// CI-85: or any version the person picked ("Change Tickets to a Version")
	const target = chosenTarget ?? (locations.workspaceCopy ?? locations.global)?.module;
	if (!target) {
		deps.notificationService.warn(`Template "${templateName}" was not found.`);
		return 0;
	}
	const groupDeps: IGroupedUpdateDeps = { ...deps, currentRoot, allRoots: roots };
	// CI-84: sealed tickets (Done, Removed, any terminal status) are never updated and never counted
	// CI-99: a chosen version only reaches tickets of the workspaces that have it (`ticketRoots`)
	const tickets = (await findTicketsUsingTemplate(deps.fileService, ticketRoots ?? roots, templateId)).filter(t => !isSealedTicketStatus(t.status, target.statuses));
	const liveFields = normalizeTemplateFields(target);
	const liveHash = hashTemplateFields(liveFields);
	const known = await knownTemplateVersions(deps.fileService, [target, locations.global?.module], locations.workspaceCopy ? { root: locations.workspaceCopy.root, templateId } : undefined);
	const targetVersion = templateVersionOf(target);
	// a ticket on a newer version than this workspace's template is left alone
	const pending = tickets.filter(t => {
		const v = snapshotTemplateVersion(t.snapshot, known);
		return t.snapshot.hash !== liveHash && (chosenTarget !== undefined || v === undefined || v <= targetVersion);
	});
	const groups = groupByTemplateVersion(pending, t => t.snapshot, known);
	if (groups.length === 0) {
		deps.notificationService.info(`Tickets using template "${templateName}": ${tickets.length} in the current workspaces, all on the latest template (${versionLabel(templateVersionOf(target))}).`);
		return 0;
	}
	const items: (ITicketPick | IQuickPickSeparator)[] = [];
	for (const group of groups) {
		items.push({ type: 'separator', label: `${group.label} · ${group.items.length} ticket${group.items.length === 1 ? '' : 's'}` });
		for (const ticket of group.items) {
			const steps = templateUpdateSteps(ticket.snapshot.fields, liveFields);
			items.push({
				label: ticket.ticketId,
				description: `${group.label}${ticket.title ? ` · ${ticket.title}` : ''}`,
				detail: steps.length ? `${steps.length} changed component${steps.length === 1 ? '' : 's'}: ${steps.slice(0, 3).map(describeTemplateStep).join('; ')}${steps.length > 3 ? '; …' : ''}` : 'Component order changed',
				picked: true,
				ticket
			});
		}
	}
	const selected = await deps.quickInputService.pick<ITicketPick>(items, {
		canPickMany: true,
		title: chosenTarget
			? `Change tickets of "${templateName}" to ${versionLabel(targetVersion)} (${pending.length} of ${tickets.length} on another version)`
			: `Tickets using template "${templateName}" ${versionLabel(templateVersionOf(target))} (${pending.length} of ${tickets.length} on an older version)`,
		placeHolder: groups.length > 1
			? `Pick the tickets to update to ${versionLabel(templateVersionOf(target))}; the newest old version is reviewed first, then each older one`
			: 'Pick the tickets to update to the latest template'
	});
	if (!selected || selected.length === 0) {
		return 0;
	}
	const picked = new Set(selected.map(p => p.ticket));
	const pickedGroups = groups.map(g => ({ ...g, items: g.items.filter(t => picked.has(t)) })).filter(g => g.items.length > 0);
	const result = await runGroupedTemplateUpdate(groupDeps, pickedGroups, target, true);
	return result.updated;
}

/**
 * CI-85: "Change Tickets to a Version": pick a version of the template, then the tickets on other versions (grouped by
 * their version, sealed ones left out) and move them to it.
 * CI-99: tickets only move to versions of their own workspace. Opened for a workspace (`workspaceUri`): that
 * workspace's versions (its copy and history, else the global template and history) and its tickets. Opened on the
 * global template: the global versions, and only the tickets of workspaces that have the picked version.
 */
export async function changeTicketsToVersion(deps: ITemplateTicketsUpdateDeps, templateId: string, templateName: string, workspaceUri: URI | undefined): Promise<number> {
	const workspaces = await deps.workspacesExplorerService.getWorkspaces();
	const roots = workspaces.map(w => w.uri);
	const root = workspaceUri ?? roots[0];
	if (!root) {
		return 0;
	}
	// UI-203: the picker names the workspace whose versions it lists
	const wsName = workspaceUri ? workspaceLabelOf(workspaceUri, workspaces) : undefined;
	const versions = workspaceUri
		? await listAvailableTemplateVersions(deps.fileService, deps.globalTemplateDir, workspaceUri, templateId)
		: await listGlobalTemplateVersions(deps.fileService, deps.globalTemplateDir, templateId);
	if (versions.length === 0) {
		deps.notificationService.warn(`Template "${templateName}" was not found.`);
		return 0;
	}
	const picked = await deps.quickInputService.pick(versions.map(v => ({ label: describeAvailableVersion(v, wsName), description: v.latest ? 'Latest' : undefined, version: v })), {
		title: wsName ? `Change tickets of "${templateName}" in workspace ${wsName} to a version` : `Change tickets of "${templateName}" to a version`,
		placeHolder: wsName
			? `Pick the version (the tickets of ${wsName} on other versions are listed next)`
			: 'Pick the version (the tickets of the workspaces that have it are listed next)'
	});
	if (!picked) {
		return 0;
	}
	const ticketRoots = workspaceUri ? [workspaceUri] : await workspacesWithVersion(deps, roots, templateId, picked.version);
	if (ticketRoots.length === 0) {
		deps.notificationService.info(`No workspace uses ${describeAvailableVersion(picked.version).split(' · ')[0]} of "${templateName}". A workspace takes a new global version first (the "+" new-ticket picker or "Update All Workspaces").`);
		return 0;
	}
	return showTicketsUsingTemplate(deps, templateId, templateName, workspaceUri ?? ticketRoots[0], picked.version.template, ticketRoots);
}

/** CI-99: the workspaces among `roots` whose versions (copy + history, else global + history) include `version`. */
async function workspacesWithVersion(deps: ITemplateTicketsUpdateDeps, roots: readonly URI[], templateId: string, version: { hash: string }): Promise<URI[]> {
	const result: URI[] = [];
	for (const r of roots) {
		if (hasAvailableVersion(await listAvailableTemplateVersions(deps.fileService, deps.globalTemplateDir, r, templateId), version)) {
			result.push(r);
		}
	}
	return result;
}
