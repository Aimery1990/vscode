/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { toAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { allTreeNodes, describeRunWithChildrenSummary } from '../common/ticketRunWithChildren.js';
import { ITicketStatusInfo } from '../../workspacesExplorer/common/templateStatuses.js';
import { IRunCompletionStatusDeps } from './runCompletionStatus.js';
import { executeRunPlan, prepareRunWithChildren } from './runTicketWithChildren.js';
import { IRunWithChildrenSessionData, RunWithChildrenEditorInput, RunWithChildrenSession } from './runWithChildrenEditorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { buildCustomModulesVisualMap } from '../../workspacesExplorer/browser/ticketRowVisuals.js';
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
		notifications.status(`Running Ticket '${name}'...`, { hideAfter: 3000 });
		const result = await runtime.runTicket({ workspaceUri: await workspaceOf(deps, folder), ticketIdOrPath: folder.toString(), runBy: 'User' });
		const summary = summarizeTicketRunForTool({ ...result, ticketId: result.ticketId || name }, 'User');
		notifications.notify({ severity: result.success || result.status === 'waiting' ? Severity.Info : Severity.Warning, message: `${describeTicketRunForTool(summary)}${summary.statusNote ? `. ${summary.statusNote}` : ''}` });
	}
});

/**
 * UI-48: one session per ticket folder (so invoking the command again focuses the same tab), kept while its tab is
 * open or while it runs (closing the tab does not stop a run; reopening shows it).
 */
interface ISessionEntry {
	session: RunWithChildrenSession;
	input?: RunWithChildrenEditorInput;
	running: boolean;
}

const sessions = new Map<string, ISessionEntry>();

function releaseIfUnused(key: string): void {
	const entry = sessions.get(key);
	if (entry && !entry.input && !entry.running) {
		sessions.delete(key);
		entry.session.dispose();
	}
}

registerAction2(class RunTicketWithChildrenAction extends Action2 {
	constructor() {
		super({ id: RUN_TICKET_WITH_CHILDREN_COMMAND_ID, title: localize2('anyagent.runTicketWithChildren', "Run Ticket and Its Children"), f1: false });
	}

	async run(accessor: ServicesAccessor, folderArg: unknown, _label?: string): Promise<void> {
		const folder = toUri(folderArg);
		if (!folder) {
			return;
		}
		const deps = depsOf(accessor);
		const runtime = accessor.get(ITicketWorkflowRuntimeService);
		const notifications = accessor.get(INotificationService);
		const editorService = accessor.get(IEditorService);
		const key = folder.toString();
		try {
			const existing = sessions.get(key);
			if (existing && (existing.running || (existing.session.phase === 'confirm' && existing.input && !existing.input.isDisposed()))) {
				// a run is on, or the tab is open and still choosing: just show it (the selection is kept)
				await openTab(editorService, key, existing);
				return;
			}
			// the confirmation tab first: nothing runs until Run is clicked
			const data = await loadSessionData(deps, folder);
			if (existing) {
				existing.session.reset(data);
				await openTab(editorService, key, existing);
				return;
			}
			const workspaceUriPromise = workspaceOf(deps, folder);
			const session: RunWithChildrenSession = new RunWithChildrenSession(data, async (plan, callbacks) => {
				entry.running = true;
				try {
					const rootId = session.rootId;
					const summary = await executeRunPlan(runtime, deps, rootId, plan, {
						workspaceUri: await workspaceUriPromise,
						folder,
						runBy: 'User',
						isCancelled: callbacks.isCancelled,
						onProgress: index => callbacks.onStart(index - 1),
						onItem: callbacks.onItem
					});
					// a short pointer when the tab is not in view; the tab is the main view
					const inView = !!entry.input && editorService.visibleEditors.includes(entry.input);
					notifications.notify({
						sticky: false,
						severity: summary.failed.length > 0 ? Severity.Warning : Severity.Info,
						message: describeRunWithChildrenSummary(summary),
						...(inView ? {} : { actions: { primary: [toAction({ id: 'anyagent.runWithChildren.show', label: 'Show Results', run: () => openTab(editorService, key, entry) })] } })
					});
					return summary;
				} finally {
					entry.running = false;
					releaseIfUnused(key);
				}
			});
			const entry: ISessionEntry = { session, running: false };
			sessions.set(key, entry);
			await openTab(editorService, key, entry);
		} catch (err) {
			notifications.error(`Run Ticket and Its Children failed: ${(err as Error | undefined)?.message || err}`);
		}
	}
});

async function openTab(editorService: IEditorService, key: string, entry: ISessionEntry): Promise<void> {
	if (!sessions.has(key)) {
		sessions.set(key, entry);
	}
	if (!entry.input || entry.input.isDisposed()) {
		const input = new RunWithChildrenEditorInput(URI.parse(key), entry.session);
		entry.input = input;
		Event.once(input.onWillDispose)(() => {
			if (entry.input === input) {
				entry.input = undefined;
				releaseIfUnused(key);
			}
		});
	}
	await editorService.openEditor(entry.input, { pinned: true });
}

async function loadSessionData(deps: IRunCompletionStatusDeps, folder: URI): Promise<IRunWithChildrenSessionData> {
	const prepared = await prepareRunWithChildren(deps, folder);
	// CI-95: each ticket's statuses come from its own template
	const statusInfos = new Map<string, ITicketStatusInfo>();
	const folders = [...allTreeNodes(prepared.tree).map(n => n.folder), ...[...prepared.infoById.values()].map(e => e.folder)];
	await Promise.all(folders.map(async f => {
		try {
			statusInfos.set(f, await deps.workspacesExplorerService.getStatusInfoForTicket(URI.parse(f)));
		} catch {
			// no lifecycle: the chip falls back to Todo
		}
	}));
	let labels;
	try {
		labels = await deps.workspacesExplorerService.getWorkspaceLabels(folder);
	} catch {
		labels = undefined;
	}
	let customModulesMap;
	try {
		customModulesMap = buildCustomModulesVisualMap(await deps.customModulesService.getCustomModules(await workspaceOf(deps, folder)));
	} catch {
		customModulesMap = undefined;
	}
	return { folder, prepared, statusInfos, labels, customModulesMap };
}
