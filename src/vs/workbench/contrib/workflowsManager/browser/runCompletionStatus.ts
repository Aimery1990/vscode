/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { ITicketStatusInfo } from '../../workspacesExplorer/common/templateStatuses.js';
import { findTemplateForType, ITemplateStatusLike } from '../../workspacesExplorer/common/ticketStatusPicker.js';
import { readTicketStatus, readTopLevelMetadata } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { readTicketFileResolvedIfExists } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { TicketWorklogStorage } from '../../workspacesExplorer/browser/ticketWorklogStorage.js';
import { parseTicketChangeRecords, TICKET_CHANGE_RECORDS_HEADING } from '../../workspacesExplorer/common/ticketChangeLog.js';
import { isFreestyleTicketType, readFreestyleSchema } from '../../customModules/common/freestyleTicket.js';
import { getTicketDependencyUpdater } from './ticketDependencyUpdater.js';
import { writeStatusProvenance } from '../../workspacesExplorer/common/ticketStatusProvenance.js';
import { isWorkflowTicketType, workflowFlowchartComponents } from '../common/workflowTicketRun.js';
import { isAnyAgentWriteAllowed, whenAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';
import { decideStatusAfterRun, effectiveRunStatusSetting, FAILED_RUN_STATUS_SETTING_KEY, hasStatusChangeSince, readTicketRunStatusOverride, RUN_STATUS_SETTING_KEY, RunOutcome, RunStatusDecision } from '../common/runCompletionStatus.js';

/**
 * Status after a successful run (CI-58), the reading / writing side. The decision itself is the pure
 * `decideStatusAfterRun` (common/runCompletionStatus.ts).
 */

export interface IRunCompletionStatusDeps {
	readonly fileService: IFileService;
	readonly workspacesExplorerService: IWorkspacesExplorerService;
	readonly customModulesService: ICustomModulesService;
	readonly logService: ILogService;
}

/** What a template (or a Freestyle structure) holds of the CI-58 settings. */
export type IRunStatusSettingsSource = Pick<ICustomModule, 'statusOnSuccessfulRun' | 'statusOnFailedRun' | 'statuses'>;

/** The ticket folder's ticket.md text (`.agents/ticket.md`, else `ticket.md`), or undefined. */
async function readTicketMd(fileService: IFileService, ticketFolder: URI): Promise<string | undefined> {
	for (const uri of [URI.joinPath(ticketFolder, '.agents', 'ticket.md'), URI.joinPath(ticketFolder, 'ticket.md')]) {
		try {
			const text = await readTicketFileResolvedIfExists(fileService, uri);
			if (text !== undefined) {
				return text;
			}
		} catch {
			// try the next location
		}
	}
	return undefined;
}

/** CI-95: the ticket's lifecycle: its template's statuses (none: the system default). */
async function ticketLifecycleOf(deps: IRunCompletionStatusDeps, ticketFolder: URI): Promise<ITicketStatusInfo | undefined> {
	try {
		return await deps.workspacesExplorerService.getStatusInfoForTicket(ticketFolder);
	} catch {
		return undefined;
	}
}

async function templateOfType(deps: IRunCompletionStatusDeps, ticketFolder: URI, ticketType: string | undefined): Promise<ICustomModule | undefined> {
	if (!ticketType) {
		return undefined;
	}
	try {
		let wsRoot: URI | undefined;
		try {
			wsRoot = await deps.workspacesExplorerService.findWorkspaceRootUri(ticketFolder);
		} catch {
			wsRoot = undefined;
		}
		return findTemplateForType(await deps.customModulesService.getCustomModules(wsRoot), ticketType);
	} catch {
		return undefined;
	}
}

/** Whether the ticket's change log (CI-50) holds a status change from `sinceEpochMs` on (newest few entries only). */
async function statusChangedSince(fileService: IFileService, ticketFolder: URI, sinceEpochMs: number): Promise<boolean> {
	try {
		const storage = new TicketWorklogStorage(fileService);
		let read = 0;
		for (const meta of await storage.listWorklogMetas(ticketFolder)) {
			const entry = await storage.readWorklogEntry(ticketFolder, meta);
			if (!entry.fullContent.includes(TICKET_CHANGE_RECORDS_HEADING)) {
				continue;
			}
			if (hasStatusChangeSince(parseTicketChangeRecords(entry.fullContent), sinceEpochMs)) {
				return true;
			}
			if (++read >= 3) {
				break;
			}
		}
	} catch {
		// no readable change log: nothing was recorded during the run
	}
	return false;
}

/**
 * Decides the status a whole-ticket run leaves on its ticket. `schema` is the template / Freestyle structure the run
 * used (holds the setting and the template statuses); `statusAtStart` the status when the run began (a different
 * status now means something set it during the run); `explicitStatus` a status a step set (Button Group decision).
 */
export async function decideTicketRunStatus(deps: IRunCompletionStatusDeps, args: {
	readonly ticketFolder: URI;
	readonly schema: ICustomModule | undefined;
	readonly outcome: RunOutcome;
	readonly statusAtStart: string | undefined;
	readonly explicitStatus?: string;
}): Promise<RunStatusDecision & { readonly currentStatus?: string; readonly completionRule?: 'decides' | 'skipped' }> {
	const text = await readTicketMd(deps.fileService, args.ticketFolder);
	const currentStatus = text !== undefined ? readTicketStatus(text) : undefined;
	const changed = !!args.statusAtStart && !!currentStatus && args.statusAtStart.trim().toLowerCase() !== currentStatus.trim().toLowerCase();
	// CI-75 precedence: 1. a stopped run changes nothing; 2. a status set by a step of the run or during the run wins;
	// 3. when Follow Children / Depends On applies, the completion rule decides (the ticket's own evaluation right after
	// the run sets Done / Blocked through these settings, or leaves the status while it waits); 4. else the setting below
	if (args.outcome !== 'stopped') {
		let applies = false;
		try {
			applies = await getTicketDependencyUpdater(deps).completionRuleApplies(args.ticketFolder);
		} catch {
			applies = false;
		}
		if (applies) {
			if (args.explicitStatus?.trim() || changed) {
				return { action: 'keep', reason: args.explicitStatus?.trim() ? `a step of the run set the status to '${args.explicitStatus.trim()}'` : 'the status was set during the run', currentStatus, completionRule: 'skipped' };
			}
			return { action: 'keep', reason: 'Follow Children / Depends On decides (CI-75 completion rule)', currentStatus, completionRule: 'decides' };
		}
	}
	const decision = decideStatusAfterRun({
		outcome: args.outcome,
		// the ticket's own setting (ticket.md) wins over the template's / structure's
		setting: effectiveRunStatusSetting(text !== undefined ? readTicketRunStatusOverride(text, 'success') : undefined, args.schema?.statusOnSuccessfulRun),
		failureSetting: effectiveRunStatusSetting(text !== undefined ? readTicketRunStatusOverride(text, 'failure') : undefined, args.schema?.statusOnFailedRun),
		explicitStatus: args.explicitStatus,
		statusChangedDuringRun: changed,
		currentStatus,
		templateStatuses: args.schema?.statuses,
		lifecycle: args.outcome === 'stopped' ? undefined : await ticketLifecycleOf(deps, args.ticketFolder)
	});
	return { ...decision, currentStatus };
}

/**
 * CI-75: the card list of a ticket (its template's fields, or a Freestyle ticket's own structure), for the "waits for a
 * person" tag and the Check result of "Run Ticket and Its Children". CI-80: a workflow ticket runs its flowchart, so its list is the steps of its flowchart's nodes. Never
 * throws (unknown: no cards).
 */
export async function loadTicketComponentFields(deps: IRunCompletionStatusDeps, ticketFolder: URI, ticketMd: string): Promise<readonly { readonly type?: string; readonly disabled?: unknown }[]> {
	const type = readTopLevelMetadata(ticketMd, 'Ticket Type') || readTopLevelMetadata(ticketMd, 'Type');
	try {
		if (isWorkflowTicketType(type)) {
			return workflowFlowchartComponents(JSON.parse((await deps.fileService.readFile(URI.joinPath(ticketFolder, '.agents', 'workflow_flowchart.json'))).value.toString()));
		}
		if (isFreestyleTicketType(type)) {
			return (await readFreestyleSchema(deps.fileService, ticketFolder))?.fields ?? [];
		}
		return (await templateOfType(deps, ticketFolder, type))?.fields ?? [];
	} catch {
		return [];
	}
}

/**
 * The two settings of a workflow: `statusOnSuccessfulRun` / `statusOnFailedRun` of its `workflow_flowchart.json` when
 * present (any value; an empty one means the default), else the workflow template's setting (unset: the default).
 */
export async function workflowSettings(fileService: IFileService, workflowFolder: URI, template: IRunStatusSettingsSource | undefined): Promise<{ success: unknown; failure: unknown }> {
	let raw: Record<string, unknown> | undefined;
	try {
		const parsed = JSON.parse((await fileService.readFile(URI.joinPath(workflowFolder, '.agents', 'workflow_flowchart.json'))).value.toString());
		raw = parsed && typeof parsed === 'object' ? parsed : undefined;
	} catch {
		// no flowchart file: the template decides
	}
	const pick = (key: string, fallback: unknown) => raw && Object.prototype.hasOwnProperty.call(raw, key) ? raw[key] : fallback;
	return { success: pick(RUN_STATUS_SETTING_KEY, template?.statusOnSuccessfulRun), failure: pick(FAILED_RUN_STATUS_SETTING_KEY, template?.statusOnFailedRun) };
}

/** The CI-58 settings of a ticket and what resolving them needs. */
export interface ITicketStatusSettings {
	/** The settings that apply (the ticket's own value, else the inherited one). */
	readonly success: unknown;
	readonly failure: unknown;
	/** The settings of the template / workflow / Freestyle structure (what "Use template default" means). */
	readonly inheritedSuccess: unknown;
	readonly inheritedFailure: unknown;
	readonly source: 'template' | 'workflow' | 'structure';
	readonly templateStatuses?: readonly ITemplateStatusLike[];
	readonly lifecycle?: ITicketStatusInfo;
}

/**
 * The inherited "status after a run" settings of a ticket: a Freestyle ticket's own structure, a workflow's flowchart
 * (then its template), else its template. `template` is the ticket's template when the caller has it already.
 */
export async function loadInheritedRunStatusSettings(fileService: IFileService, ticketFolder: URI, type: string | undefined, template: IRunStatusSettingsSource | undefined): Promise<{ success: unknown; failure: unknown; source: 'template' | 'workflow' | 'structure'; templateStatuses?: readonly ITemplateStatusLike[] }> {
	if (isFreestyleTicketType(type)) {
		const schema = await readFreestyleSchema(fileService, ticketFolder).catch(() => undefined);
		return { success: schema?.statusOnSuccessfulRun, failure: schema?.statusOnFailedRun, source: 'structure', templateStatuses: schema?.statuses };
	}
	if (isWorkflowTicketType(type)) {
		const settings = await workflowSettings(fileService, ticketFolder, template);
		return { ...settings, source: 'workflow', templateStatuses: template?.statuses };
	}
	return { success: template?.statusOnSuccessfulRun, failure: template?.statusOnFailedRun, source: 'template', templateStatuses: template?.statuses };
}

/**
 * The "status after a run" settings of any ticket (used by the dependency / children updates, CI-59 / CI-62): the
 * ticket's own value in ticket.md first, then the inherited one ({@link loadInheritedRunStatusSettings}).
 */
export async function loadTicketStatusSettings(deps: IRunCompletionStatusDeps, ticketFolder: URI, ticketMd: string): Promise<ITicketStatusSettings> {
	const type = readTopLevelMetadata(ticketMd, 'Ticket Type') || readTopLevelMetadata(ticketMd, 'Type');
	const lifecycle = await ticketLifecycleOf(deps, ticketFolder);
	const template = isFreestyleTicketType(type) ? undefined : await templateOfType(deps, ticketFolder, type);
	const inherited = await loadInheritedRunStatusSettings(deps.fileService, ticketFolder, type, template);
	return {
		success: effectiveRunStatusSetting(readTicketRunStatusOverride(ticketMd, 'success'), inherited.success),
		failure: effectiveRunStatusSetting(readTicketRunStatusOverride(ticketMd, 'failure'), inherited.failure),
		inheritedSuccess: inherited.success,
		inheritedFailure: inherited.failure,
		source: inherited.source,
		templateStatuses: inherited.templateStatuses,
		lifecycle
	};
}

/**
 * At the end of a workflow run: moves the workflow ticket to its "on successful run" status (Done by default) or "on
 * failed run" status (Blocked by default) through the normal status writer, recorded as the Workflow (CI-50). A
 * stopped run changes nothing; a status set during the run (from `startedAt` on) wins. Never throws; returns a
 * one-line description for the run log.
 */
export async function applyStatusAfterWorkflowRun(deps: IRunCompletionStatusDeps, workflowUri: string | URI, workflowName: string, startedAt: number, outcome: RunOutcome): Promise<string> {
	if (outcome === 'stopped') {
		return 'Status after run: not changed (the run was stopped).';
	}
	if (!isAnyAgentWriteAllowed()) {
		// UI-40: re-evaluated (and written) once the signed-in account is confirmed
		deps.logService.info('[RunCompletionStatus] Not signed in yet: the status after the run is set once the signed-in account is confirmed.');
		void whenAnyAgentWriteAllowed().then(() => applyStatusAfterWorkflowRun(deps, workflowUri, workflowName, startedAt, outcome)).then(message => deps.logService.info(`[RunCompletionStatus] ${message}`));
		return 'Status after run: waiting until you are signed in.';
	}
	const folder = typeof workflowUri === 'string' ? URI.parse(workflowUri) : workflowUri;
	// CI-59: the tickets depending on this workflow follow its outcome (queued, after the status below is written)
	const notifyDependents = () => void getTicketDependencyUpdater(deps).onOutcome(folder, { status: outcome === 'success' ? 'success' : 'failed', at: Date.now(), source: 'workflow' });
	try {
		const text = await readTicketMd(deps.fileService, folder);
		if (text === undefined) {
			return 'Status after run: no ticket.md for this workflow, status not changed.';
		}
		const template = await templateOfType(deps, folder, readTopLevelMetadata(text, 'Ticket Type') || 'workflow');
		const settings = await workflowSettings(deps.fileService, folder, template);
		const decision = decideStatusAfterRun({
			outcome,
			setting: effectiveRunStatusSetting(readTicketRunStatusOverride(text, 'success'), settings.success),
			failureSetting: effectiveRunStatusSetting(readTicketRunStatusOverride(text, 'failure'), settings.failure),
			statusChangedDuringRun: await statusChangedSince(deps.fileService, folder, startedAt),
			currentStatus: readTicketStatus(text),
			templateStatuses: template?.statuses,
			lifecycle: await ticketLifecycleOf(deps, folder)
		});
		if (decision.action === 'keep') {
			return `Status after run: not changed (${decision.reason}).`;
		}
		await deps.workspacesExplorerService.setEntityStatus(folder, decision.status, { kind: 'Workflow', name: workflowName || 'Workflow Run' });
		if (outcome === 'failed') {
			// CI-86: set by the system (an automatic Blocked can be cleared later)
			await writeStatusProvenance(deps.fileService, folder, decision.status, `${workflowName || 'Workflow Run'} (unsuccessful run)`);
		}
		return `Status after run: set to '${decision.status}' (${decision.reason}).`;
	} catch (err) {
		deps.logService.warn('[RunCompletionStatus] Failed to set the status after the workflow run:', err);
		return `Status after run: not changed (error: ${err?.message || String(err)}).`;
	} finally {
		notifyDependents();
	}
}
