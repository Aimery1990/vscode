/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hasKey } from '../../../../base/common/types.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { readDependsOn } from '../../workspacesExplorer/common/ticketDependencies.js';
import { hasCheckComponent, TicketRunBy } from '../../workspacesExplorer/common/ticketFailure.js';
import { readIndependentFromParent } from '../../workspacesExplorer/common/ticketFollowChildren.js';
import { readTicketLabels, readTicketStatus, readTopLevelMetadata } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { ITicketStatusInfo } from '../../workspacesExplorer/common/templateStatuses.js';
import { describeRunWait, endedOrWaiting, IHumanWaits, waitsOfAiCall } from '../common/runWaits.js';
import { createSubWorkflowCallChain, withAiCall } from '../common/subWorkflowCallGraph.js';
import { markPlannedInBatch } from '../common/ticketRunActivity.js';
import { allTreeNodes, IExternalTicket, IRunPlan, IRunTreeNode, IRunCheckResult, IRunWithChildrenItem, IRunWithChildrenSummary, RunWithChildrenSelection, summarizeRunChecks, summarizeRunWithChildren } from '../common/ticketRunWithChildren.js';
import { countStepOutcomes } from '../common/stepOutcome.js';
import { IRunCompletionStatusDeps, loadTicketComponentFields } from './runCompletionStatus.js';
import { getTicketDependencyUpdater } from './ticketDependencyUpdater.js';
import { ITicketRunResult, ITicketWorkflowRuntimeService } from './ticketWorkflowRuntime.js';

/**
 * "Run Ticket and Its Children" (CI-75), the reading and running part (the selection, the order and the summary are
 * in common/ticketRunWithChildren.ts). Used by the Workspaces tree's context menu (after the confirmation panel,
 * runBy User) and by the in-app AI's anyagent_run_ticket with include_children (no panel, runBy AI Agent).
 */

const MAX_DEPTH = 12;
const MAX_NODES = 2000;
const MAX_EXTERNALS = 200;
const SKIPPED_FOLDERS = new Set(['node_modules', 'attachments', 'worklogs', 'fields', '__pycache__']);

function isRemovedStatus(status: string | undefined, lifecycle: ITicketStatusInfo | undefined): boolean {
	if (!status) {
		return false;
	}
	try {
		if (lifecycle) {
			return lifecycle.getCategory(status) === 'Removed';
		}
	} catch {
		// fall back to the name
	}
	return /remove|cancel|discard/i.test(status);
}

/** A metadata value without quotes; `None` and empty are no value. */
function cleanValue(raw: string | undefined): string | undefined {
	const v = raw?.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
	return v && v.toLowerCase() !== 'none' ? v : undefined;
}

async function readText(deps: IRunCompletionStatusDeps, uri: URI): Promise<string | undefined> {
	try {
		return (await deps.fileService.readFile(uri)).value.toString();
	} catch {
		return undefined;
	}
}

interface ITicketInfo {
	readonly id: string;
	readonly title?: string;
	readonly status?: string;
	readonly type?: string;
	readonly labels: readonly string[];
	readonly removed: boolean;
	readonly waitsForPerson: boolean;
	readonly independent: boolean;
	readonly dependsOn: readonly string[];
}

/** What the panel and the planner need of one ticket folder, or undefined when it has no ticket.md. */
async function readTicketInfo(deps: IRunCompletionStatusDeps, dir: URI): Promise<ITicketInfo | undefined> {
	const text = await readText(deps, URI.joinPath(dir, '.agents', 'ticket.md'));
	if (text === undefined) {
		return undefined;
	}
	const name = dir.path.split('/').filter(Boolean).pop() || '';
	const readme = await readText(deps, URI.joinPath(dir, '.agents', 'README.md'));
	const title = (readme ? readTopLevelMetadata(readme, 'Title')?.trim() : undefined) || cleanValue(readTopLevelMetadata(text, 'Title'));
	const status = readTicketStatus(text);
	const type = cleanValue(readTopLevelMetadata(text, 'Ticket Type') || readTopLevelMetadata(text, 'Entity Type'))?.toLowerCase();
	const fields = await loadTicketComponentFields(deps, dir, text);
	// CI-95: Removed by the category the ticket's own template gives its status
	const lifecycle = await lifecycleOf(deps, dir, type);
	return {
		id: (readTopLevelMetadata(text, 'Ticket ID') || name).trim().toUpperCase(),
		title: title || undefined,
		status,
		type,
		labels: readTicketLabels(text),
		removed: isRemovedStatus(status, lifecycle),
		waitsForPerson: fields.some(f => (f.type || '').toLowerCase() === 'button_group' && f.disabled !== true),
		independent: readIndependentFromParent(text),
		dependsOn: readDependsOn(text)
	};
}

/** CI-95: the ticket's lifecycle (its template's statuses, else the system default). */
async function lifecycleOf(deps: IRunCompletionStatusDeps, folder: URI, type?: string): Promise<ITicketStatusInfo | undefined> {
	try {
		return await deps.workspacesExplorerService.getStatusInfoForTicket(folder, type);
	} catch {
		return undefined;
	}
}

/** The ticket tree under (and including) `folder`: every folder with `.agents/ticket.md`. */
export async function buildRunTree(deps: IRunCompletionStatusDeps, folder: URI): Promise<IRunTreeNode | undefined> {
	let nodes = 0;
	/** The ticket nodes found in `dir`'s sub-folders (through plain folders). */
	const collect = async (dir: URI, depth: number): Promise<IRunTreeNode[]> => {
		if (depth > MAX_DEPTH || nodes >= MAX_NODES) {
			return [];
		}
		let entries;
		try {
			entries = (await deps.fileService.resolve(dir)).children ?? [];
		} catch {
			return [];
		}
		const found: IRunTreeNode[] = [];
		for (const e of entries) {
			if (!e.isDirectory || e.name.startsWith('.') || SKIPPED_FOLDERS.has(e.name.toLowerCase())) {
				continue;
			}
			const node = await nodeOf(e.resource, depth + 1);
			if (node) {
				found.push(node);
			} else {
				found.push(...await collect(e.resource, depth + 1));
			}
		}
		return found;
	};
	const nodeOf = async (dir: URI, depth: number): Promise<IRunTreeNode | undefined> => {
		const info = await readTicketInfo(deps, dir);
		if (!info) {
			return undefined;
		}
		nodes++;
		const children = info.removed ? [] : await collect(dir, depth);
		return { ...info, folder: dir.toString(), children };
	};
	return nodeOf(folder, 0);
}

/** The tree and every ticket outside it that the tree (fully selected) may need, transitively. */
export interface IPreparedRunWithChildren {
	readonly tree: IRunTreeNode;
	/** The workspace's tickets outside the tree that the tree's Depends On can reach, by ID. */
	readonly infoById: ReadonlyMap<string, IExternalTicket>;
}

export async function prepareRunWithChildren(deps: IRunCompletionStatusDeps, folder: URI): Promise<IPreparedRunWithChildren> {
	const tree = await buildRunTree(deps, folder);
	if (!tree) {
		throw new Error(`No ticket found at ${folder.toString()}`);
	}
	const infoById = new Map<string, IExternalTicket>();
	const inTree = new Set(allTreeNodes(tree).map(n => n.id));
	let frontier = allTreeNodes(tree).flatMap(n => n.dependsOn ?? []).filter(id => !inTree.has(id));
	if (frontier.length > 0) {
		const folders = await getTicketDependencyUpdater(deps).ticketFoldersById(folder);
		const seen = new Set<string>();
		while (frontier.length > 0 && infoById.size < MAX_EXTERNALS) {
			const next: string[] = [];
			for (const id of frontier) {
				if (seen.has(id) || inTree.has(id)) {
					continue;
				}
				seen.add(id);
				const dir = folders.get(id);
				const info = dir ? await readTicketInfo(deps, dir) : undefined;
				if (dir && info) {
					infoById.set(id, { id, folder: dir.toString(), title: info.title, status: info.status, type: info.type, labels: info.labels, removed: info.removed, waitsForPerson: info.waitsForPerson, dependsOn: info.dependsOn });
					next.push(...info.dependsOn);
				}
			}
			frontier = next;
		}
	}
	return { tree, infoById };
}

export interface IRunWithChildrenArgs {
	readonly workspaceUri: URI;
	readonly folder: URI;
	readonly runBy: TicketRunBy;
	readonly runByName?: string;
	/** ANYAG-0349: values for the named (root) ticket's variables, for its run only; the other tickets get none. */
	readonly rootInputParams?: Record<string, unknown>;
	/** Before each run: index (1-based), total and the ticket ID. */
	readonly onProgress?: (index: number, total: number, id: string) => void;
	/** After each planned entry ends (index 0-based in the plan): its outcome (UI-48: the tab's live rows). */
	readonly onItem?: (index: number, item: IRunWithChildrenItem) => void;
	readonly isCancelled?: () => boolean;
	/** UI-51: the batch id recorded with every run of this plan (default: a new one per call). */
	readonly batchId?: string;
	/** CI-278: an AI's tool call runs the plan: also a button deep inside a ticket (Sub-Workflow, database) leaves it waiting. */
	readonly ai?: { readonly callId: string; readonly waits: IHumanWaits };
}

/**
 * Runs a plan one ticket at a time and returns the summary. A failing ticket does not stop the queue; a ticket that
 * waits for a person stays waiting (its run ends later, like any run) and the queue goes on. Never throws for a single
 * ticket's failure.
 */
export async function executeRunPlan(runtime: Pick<ITicketWorkflowRuntimeService, 'runTicket'>, deps: IRunCompletionStatusDeps, rootId: string, plan: IRunPlan, args: IRunWithChildrenArgs): Promise<IRunWithChildrenSummary> {
	const runBy = args.runByName ? `${args.runBy} (${args.runByName})` : args.runBy;
	const items: IRunWithChildrenItem[] = [];
	const batchId = args.batchId ?? `batch_${Date.now().toString(36)}_${generateUuid().slice(0, 8)}`;
	const record = (index: number, item: IRunWithChildrenItem) => {
		items.push(item);
		args.onItem?.(index, item);
	};
	const readStatus = async (folder: URI) => {
		const text = await readText(deps, URI.joinPath(folder, '.agents', 'ticket.md'));
		return text === undefined ? undefined : readTicketStatus(text);
	};
	/** UI-49: the Check result, only for a ticket with Check cards (the tree's "has Checks" notion, CI-72). */
	const checksOf = async (folder: URI, result: ITicketRunResult): Promise<IRunCheckResult | undefined> => {
		if (result.kind === 'workflow') {
			return undefined; // CI-80: a workflow's results are its nodes (a Check inside a node fails its node)
		}
		const text = await readText(deps, URI.joinPath(folder, '.agents', 'ticket.md'));
		const fields = text === undefined ? [] : await loadTicketComponentFields(deps, folder, text);
		if (!hasCheckComponent(fields)) {
			return undefined;
		}
		const enabled = fields.filter(f => f.type === 'check' && f.disabled !== true && f.disabled !== 'true').length;
		return summarizeRunChecks(result.stepResults, enabled);
	};
	// CI-132: the plan's tickets run in its order: a finished run does not start one of them automatically meanwhile
	const unmark = markPlannedInBatch(plan.order.map(e => e.folder));
	try {
		await runPlanItems();
	} finally {
		unmark();
	}
	const rootStatus = await readStatus(args.folder);
	return summarizeRunWithChildren(rootId, runBy, plan.order, items, plan.skipped, rootStatus);

	async function runPlanItems(): Promise<void> {
		for (let i = 0; i < plan.order.length; i++) {
			const entry = plan.order[i];
			const base = { id: entry.id, isRoot: entry.isRoot, pass: entry.pass, ...(entry.external ? { external: true } : {}) };
			if (args.isCancelled?.()) {
				record(i, { ...base, outcome: 'cancelled' });
				continue;
			}
			args.onProgress?.(i + 1, plan.order.length, entry.id);
			let waitingAt: string | undefined;
			let onWaiting: (() => void) | undefined;
			const waiting = new Promise<void>(resolve => { onWaiting = resolve; });
			const markWaiting = (info: { fieldType: string; fieldLabel: string }) => {
				if (info.fieldType === 'button_group' && waitingAt === undefined) {
					waitingAt = info.fieldLabel;
					onWaiting?.();
				}
			};
			const aiCallId = args.ai ? `${args.ai.callId}#${i + 1}` : undefined;
			const run = runtime.runTicket({
				workspaceUri: args.workspaceUri,
				ticketIdOrPath: entry.folder,
				runBy: args.runBy,
				runByName: args.runByName,
				...(entry.isRoot && args.rootInputParams ? { inputParams: args.rootInputParams } : {}),
				runBatchId: batchId,
				runBatchRootId: rootId,
				isCancelled: args.isCancelled,
				...(aiCallId ? { callChain: withAiCall(createSubWorkflowCallChain(), aiCallId) } : { onStepMessage: markWaiting })
			});
			if (args.ai && aiCallId) {
				const { waits } = args.ai;
				const first = await endedOrWaiting(run.catch(() => undefined), waits, () => waitsOfAiCall(waits, aiCallId));
				if (hasKey(first, { waiting: true })) {
					const waitingFor = first.waiting.map(describeRunWait);
					record(i, { ...base, outcome: 'waiting', waitingAt: waitingFor[0].node ?? waitingFor[0].card, waitingFor, statusAfter: await readStatus(URI.parse(entry.folder)) });
					continue;
				}
			}
			const ended: { readonly kind: 'ended'; readonly result: ITicketRunResult | undefined } | { readonly kind: 'waiting' } = await Promise.race([
				run.then(r => ({ kind: 'ended' as const, result: r }), () => ({ kind: 'ended' as const, result: undefined })),
				waiting.then(() => ({ kind: 'waiting' as const }))
			]);
			const folderUri = URI.parse(entry.folder);
			if (ended.kind === 'waiting') {
				run.catch(() => undefined);
				record(i, { ...base, outcome: 'waiting', waitingAt, statusAfter: await readStatus(folderUri) });
				continue;
			}
			const r = ended.result;
			if (!r) {
				record(i, { ...base, outcome: 'failed', error: 'The run could not start', statusAfter: await readStatus(folderUri) });
				continue;
			}
			const failed = r.stepResults?.find(s => s.status === 'failed');
			if (r.status === 'waiting') {
				// CI-80: a workflow ticket waiting for a person (the same as a ticket's Button Group)
				record(i, { ...base, outcome: 'waiting', waitingAt: r.waitingAt, statusAfter: await readStatus(folderUri) });
				continue;
			}
			if (r.status === 'stopped' || (!r.success && args.isCancelled?.() && !failed)) {
				record(i, { ...base, outcome: 'cancelled', stopped: true, statusAfter: await readStatus(folderUri) });
				continue;
			}
			const checks = await checksOf(folderUri, r);
			const withChecks = { ...(checks ? { checks } : {}), steps: countStepOutcomes(r.stepResults) };
			record(i, r.success
				? { ...base, outcome: 'succeeded', statusAfter: await readStatus(folderUri), ...withChecks }
				: { ...base, outcome: 'failed', failedStep: r.failedStep ?? failed?.fieldLabel, error: failed?.error || r.error, statusAfter: await readStatus(folderUri), ...withChecks });
		}
	}
}

/** The whole thing without a panel (the AI tool): the default selection (everything, every needed dependency). */
export async function runTicketWithChildren(runtime: Pick<ITicketWorkflowRuntimeService, 'runTicket'>, deps: IRunCompletionStatusDeps, args: IRunWithChildrenArgs): Promise<IRunWithChildrenSummary> {
	const prepared = await prepareRunWithChildren(deps, args.folder);
	const plan = new RunWithChildrenSelection(prepared.tree, prepared.infoById).plan();
	return executeRunPlan(runtime, deps, prepared.tree.id, plan, args);
}
