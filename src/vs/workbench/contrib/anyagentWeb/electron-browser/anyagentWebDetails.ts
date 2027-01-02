/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * ANYAG-0586 (UI-111): the look of the Workspaces tree and the ticket page for AnyAgent Web, so the website draws them
 * exactly like this app: each tree row's status category, labels, count pill (problems / all levels), failure and
 * Check markers, removed flag, the type icons and colours (templates first), the workspace label colours, and the
 * ticket page's type visual and Work Log entries. Read-only: nothing is written, and only what the app shows anyway.
 */

import { IHumanDecisionService, ticketFolderPathOf, ticketKeyOf } from '../../workflowsManager/common/humanDecision.js';
import { IWorkflowExecutionService } from '../../workflowsManager/common/workflowExecutionService.js';
import { relativePath, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { compactToolData } from '../../aiAgent/common/toolResultFit.js';
import { TicketDataEngine } from '../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { buildCustomModulesVisualMap, CustomModulesVisualMap, resolveTicketTypeVisual } from '../../workspacesExplorer/browser/ticketRowVisuals.js';
import { collectFailingDescendants, countFailing, describeFailingFraction, describeProblemsBelow, describeTicketFailure, listProblemTickets, PROBLEM_LIST_CAP, PROBLEM_LIST_HINT, readTicketLastRunRecord } from '../../workspacesExplorer/common/ticketFailure.js';
import { countSubtree, describeChildCountPill, ITicketSubtreeFolder, ITicketSubtreeNode, ITicketSubtreeSummary } from '../../workspacesExplorer/common/ticketSubtreeCount.js';
import { parseWorklogEntries, worklogEntriesNewestFirst } from '../../workspacesExplorer/common/ticketWorklogPaging.js';
import { formatWorklogHeadingForDisplay } from '../../workspacesExplorer/common/worklogTime.js';
import { maskCardValuesForAi, maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { parseTicketSummary, TICKET_SUMMARY_FILE } from '../../workspacesExplorer/common/ticketSummary.js';
import { EntityDetailEditor } from '../../workspacesExplorer/browser/entityDetailEditor.js';
import { readTicketLabels } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { readTicketMdForFields } from '../../workspacesExplorer/common/ticketMdRead.js';
import { IWorkspaceItem, IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IOldRunProtection } from '../../aiAgent/browser/oldRunProtection.js';
import { withAskedOfLog } from '../../aiAgent/browser/orchestration/savedJob.js';
import { pickAiAgentRunRecord } from '../../aiAgent/common/aiAgentConfig.js';
import { aiAgentRunStatus } from '../../aiAgent/common/aiAgentOutput.js';
import { RUN_LOG_FOLDER } from '../../aiAgent/common/aiAgentRunLog.js';
import { addAiAgentSettingsForWeb, aiAgentCardsWithRuns, copyFieldsWithoutRunDetails, markedNotCheckedForWeb, withoutRunDetailsForWeb } from '../common/anyagentWebAiAgent.js';
import { markTemplateSounds, ttsFieldsOf } from '../common/anyagentWebAudio.js';
import { addCardRunTimesForWeb } from '../common/anyagentWebCardRun.js';
import { addWebFolderNodes, IAnyAgentWebCountPill, IAnyAgentWebProblemTicket, IAnyAgentWebTreeNode, webFolderNodes } from '../common/anyagentWebRequests.js';

/** At most this many Work Log entries (newest first) and characters per entry go to the website. */
const WORKLOG_MAX_ENTRIES = 30;
const WORKLOG_MAX_BODY = 6000;
/** UI-208: a ticket longer than this is shown as an overview (the relay takes at most 5 MB per answer). */
const MAX_TICKET_CHARS = 1_000_000;
/** CI-290: a longer ticket JSON is left out (no copy button), so that the page itself always arrives. */
const MAX_COPY_CHARS = 1_000_000;

const NOTHING_HIDDEN = new Set<never>();

/** The copied ticket JSON as the website may see it: card values masked by their keys, then the free text. */
export function maskTicketJsonForWeb(json: string): string {
	try {
		const payload = JSON.parse(json) as Record<string, unknown>;
		if (payload && typeof payload === 'object' && payload.fields && typeof payload.fields === 'object' && !Array.isArray(payload.fields)) {
			payload.fields = maskCardValuesForAi(copyFieldsWithoutRunDetails(payload.fields as Record<string, unknown>));
		}
		return maskSecretsInTextForWeb(JSON.stringify(payload, null, 2));
	} catch {
		return maskSecretsInTextForWeb(json);
	}
}

export interface IAnyAgentWebTypeVisual {
	readonly icon: string;
	readonly color: string;
}

export class AnyAgentWebDetails {
	constructor(
		@IWorkspacesExplorerService private readonly workspacesService: IWorkspacesExplorerService,
		@ICustomModulesService private readonly customModulesService: ICustomModulesService,
		@IFileService private readonly fileService: IFileService,
		@IHumanDecisionService private readonly decisions: IHumanDecisionService,
		@IWorkflowExecutionService private readonly workflowExecution: IWorkflowExecutionService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IOldRunProtection private readonly oldRuns: IOldRunProtection
	) { }

	/** UI-197: the tickets (folder keys) a decision waits on: its own ticket, and the workflow whose run waits. */
	private waitingDecisionKeys(): Map<string, number> {
		const keys = new Map<string, number>();
		const add = (uri: string | undefined) => {
			// a workflow run's URI may be its canvas file (<folder>/.agents/workflow_flowchart.json): its folder counts
			const k = uri ? ticketKeyOf(ticketFolderPathOf(uri)) : '';
			if (k) {
				keys.set(k, (keys.get(k) ?? 0) + 1);
			}
		};
		for (const p of this.decisions.getPending()) {
			add(p.ticketUri);
			if (p.workflowRunId) {
				add(this.workflowExecution.getRun(p.workflowRunId)?.workflowUri);
			}
		}
		return keys;
	}

	/** UI-113: the folder of a managed workspace by its ID (`CODE-0000` or the code), or undefined. */
	workspaceUriOf(workspaceId: unknown): Promise<URI | undefined> {
		return this.workspaceUri(workspaceId);
	}

	private async workspaceUri(workspaceId: unknown): Promise<URI | undefined> {
		if (typeof workspaceId !== 'string' || !workspaceId) {
			return undefined;
		}
		const want = workspaceId.trim().toLowerCase();
		const list: IWorkspaceItem[] = await this.workspacesService.getWorkspaces().catch(() => []);
		for (const ws of list) {
			if (ws.isMissing) {
				continue;
			}
			const code = (ws.code || await this.workspacesService.resolveWorkspaceCode(ws.uri).catch(() => '') || '').toLowerCase();
			if (code && (`${code}-0000` === want || code === want)) {
				return ws.uri;
			}
		}
		return undefined;
	}

	private async typeVisuals(wsUri: URI): Promise<CustomModulesVisualMap> {
		try {
			return buildCustomModulesVisualMap(await this.customModulesService.getCustomModules(wsUri));
		} catch {
			return buildCustomModulesVisualMap([]);
		}
	}

	private static visualOf(type: string, map: CustomModulesVisualMap): IAnyAgentWebTypeVisual {
		const v = resolveTicketTypeVisual(type, map);
		return { icon: v.icon.id, color: v.color };
	}

	/** The count pill of a folder's sub-tree, like the tree draws it (mode All Levels, no status filter, no removed). */
	static countPill(children: readonly ITicketSubtreeNode[], truncated: boolean, ancestorsOf: (resource: URI) => readonly string[] = () => []): IAnyAgentWebCountPill | undefined {
		const sub: ITicketSubtreeSummary = { children, truncated };
		const counts = countSubtree(sub, NOTHING_HIDDEN, false);
		const pill = describeChildCountPill(counts, 'all');
		if (!pill) {
			return undefined;
		}
		const problemText = describeProblemsBelow(collectFailingDescendants(sub, NOTHING_HIDDEN, false));
		const fraction = problemText ? describeFailingFraction(countFailing(sub, NOTHING_HIDDEN, false), 'all', counts) : undefined;
		if (fraction) {
			// UI-170: the list behind the red number (the website marks the ones its own status filter hides)
			const problemList = listProblemTickets(sub, NOTHING_HIDDEN, false).slice(0, PROBLEM_LIST_CAP).map((item): IAnyAgentWebProblemTicket => ({
				ticket_id: item.ticketId,
				title: maskSecretsInTextForWeb(item.title),
				reason: maskSecretsInTextForWeb(item.reason),
				kind: item.kind,
				...(item.status ? { status: item.status } : {}),
				...(item.category ? { status_category: item.category } : {}),
				ancestors: item.resource ? [...ancestorsOf(item.resource)] : []
			}));
			return {
				text: `${fraction.numerator}/${fraction.denominator}`, problems: fraction.numerator, total: fraction.denominator,
				tooltip: maskSecretsInTextForWeb(`${fraction.summary}\n\n${problemText}\n\n${PROBLEM_LIST_HINT}\n\n${pill.tooltip}`),
				problem_list: problemList
			};
		}
		return { text: pill.text, tooltip: maskSecretsInTextForWeb(problemText ? `${problemText}\n\n${pill.tooltip}` : pill.tooltip) };
	}

	/** Adds the tree look to a getTree answer (`treeResultForWeb`); an unknown workspace leaves it as it is. */
	async addTreeDetails(result: { workspace_id?: unknown; base_ticket_path?: unknown; nodes: IAnyAgentWebTreeNode[] } & Record<string, unknown>): Promise<void> {
		const wsUri = await this.workspaceUri(result.workspace_id);
		if (!wsUri) {
			return;
		}
		const map = await this.typeVisuals(wsUri);
		const summary = await this.workspacesService.getTicketSubtreeSummary(wsUri).catch(() => undefined);
		const byPath = new Map<string, ITicketSubtreeNode>();
		// UI-170: the ticket IDs above each ticket (workspace first), for the problem lists of the count pills
		const ancestorIds = new Map<string, readonly string[]>();
		const walkIds = (nodes: readonly ITicketSubtreeNode[], above: readonly string[]) => {
			for (const n of nodes) {
				if (n.resource) {
					ancestorIds.set(n.resource.toString(), above);
				}
				walkIds(n.children, n.ticketId ? [...above, n.ticketId] : above);
			}
		};
		walkIds(summary?.children ?? [], []);
		const ancestorsOf = (resource: URI) => ancestorIds.get(resource.toString()) ?? [];
		const walk = (nodes: readonly ITicketSubtreeNode[], folders: readonly ITicketSubtreeFolder[] | undefined) => {
			for (const n of nodes) {
				const rel = n.resource ? relativePath(wsUri, n.resource) : undefined;
				if (rel) {
					byPath.set(`/${rel}`.toLowerCase(), n);
				}
				walk(n.children, n.folders);
			}
			// UI-138: the tickets inside plain folders (CI-155 run folders) get the same tree look
			for (const f of folders ?? []) {
				walk(f.children, f.folders);
			}
		};
		walk(summary?.children ?? [], summary?.folders);

		// UI-138 (ANYAG-0694): the plain folders (run folders) with the tickets in them, as the desktop tree lists them
		const pathOf = (resource: URI) => {
			const rel = relativePath(wsUri, resource);
			return rel ? `/${rel}` : undefined;
		};
		const basePath = typeof result.base_ticket_path === 'string' ? result.base_ticket_path : '/';
		if (summary) {
			addWebFolderNodes(result.nodes, p => byPath.get(p.toLowerCase())?.folders, pathOf);
			const baseFolders = basePath === '/' ? summary.folders : byPath.get(basePath.toLowerCase())?.folders;
			result.nodes.push(...webFolderNodes(baseFolders, pathOf));
		}

		const types = new Set<string>();
		const reads: Promise<void>[] = [];
		const waiting = this.waitingDecisionKeys();
		const pendingRuns = new Map<string, number>();
		for (const p of this.decisions.getPending()) {
			if (p.workflowRunId) {
				pendingRuns.set(p.workflowRunId, (pendingRuns.get(p.workflowRunId) ?? 0) + 1);
			}
		}
		const visit = (nodes: IAnyAgentWebTreeNode[]) => {
			for (const node of nodes) {
				if (node.node_kind === 'folder') {
					visit(node.children);
					continue;
				}
				types.add(node.ticket_type || 'task');
				const s = byPath.get(String(node.ticket_path || '').toLowerCase());
				if (s) {
					node.status_category = s.category;
					node.removed = s.removed;
					const pill = AnyAgentWebDetails.countPill(s.children, !!summary?.truncated, ancestorsOf);
					if (pill) {
						node.count_pill = pill;
					}
					if (s.failure) {
						node.failure = maskSecretsInTextForWeb(describeTicketFailure({ reasons: s.failure.reasons }));
					}
					if (s.checkRun) {
						node.check_run = { state: s.checkRun.state, tooltip: maskSecretsInTextForWeb(s.checkRun.tooltip) };
					}
					// UI-197: a run waits here for a person's decision (the web answers it on the ticket page)
					// (a workflow: the decisions of the run its canvas shows, as getRunState finds them)
					const activeRunId = s.resource && pendingRuns.size ? this.workflowExecution.getActiveRun(s.resource)?.runId : undefined;
					const waitingCount = (s.resource ? waiting.get(ticketKeyOf(s.resource.toString())) : undefined) || (activeRunId ? pendingRuns.get(activeRunId) : undefined);
					if (waitingCount) {
						node.waiting_decisions = waitingCount;
					}
					if (s.resource) {
						const resource = s.resource;
						// UI-148: only the top and the trailing section of the file (a ticket.md can be many MB)
						reads.push(readTicketMdForFields(this.fileService, joinPath(resource, '.agents', 'ticket.md'), ['Labels']).then(c => {
							node.labels = readTicketLabels(c.text).map(maskSecretsInTextForWeb);
						}, () => { /* no labels */ }));
					}
				}
				visit(node.children);
			}
		};
		visit(result.nodes);
		await Promise.all(reads);
		result.type_visuals = Object.fromEntries([...types].map(t => [t, AnyAgentWebDetails.visualOf(t, map)]));
		const labels = await this.workspacesService.getWorkspaceLabels(wsUri).catch(() => []);
		result.workspace_labels = labels.map(l => ({ name: maskSecretsInTextForWeb(l.name), color: l.color }));
		if (basePath === '/' && summary) {
			const pill = AnyAgentWebDetails.countPill(summary.children, summary.truncated, ancestorsOf);
			if (pill) {
				result.workspace_count_pill = pill;
			}
		}
	}

	/**
	 * UI-208: the whole ticket for the page. The tool gives the AI an overview without values when a ticket is large (e.g.
	 * after a long AI Agent run), and the page then had no cards at all.
	 */
	async wholeTicket(overview: Record<string, unknown>): Promise<Record<string, unknown>> {
		this.ticketEngine ??= this.instantiationService.createInstance(TicketDataEngine);
		const data = compactToolData(await this.ticketEngine.getTicketDataForTool(String(overview.workspace_id ?? ''), String(overview.ticket_path ?? overview.ticket_id ?? '')));
		const whole = withoutRunDetailsForWeb(await this.withNotChecked({ workspace_id: overview.workspace_id, ticket_path: overview.ticket_path, ...data }));
		return JSON.stringify(whole).length > MAX_TICKET_CHARS ? overview : whole;
	}
	private ticketEngine: TicketDataEngine | undefined;

	/** UI-257: marks the runs of which more than half was not checked. For older runs only their logs say it. */
	async withNotChecked(ticket: Record<string, unknown>): Promise<Record<string, unknown>> {
		const { workspace_id, ticket_path, self_defined_data: values } = ticket;
		const root = await this.workspaceUri(workspace_id);
		const path = typeof ticket_path === 'string' ? ticket_path : '';
		if (!root || !path || path.includes('..') || !values || typeof values !== 'object') {
			return ticket;
		}
		const folder = joinPath(root, ...path.split('/').filter(Boolean));
		const shown = await Promise.all(Object.entries(values).map(async ([name, value]): Promise<[string, unknown]> => {
			const run = pickAiAgentRunRecord(value);
			return [name, run && aiAgentRunStatus(await withAskedOfLog(this.fileService, folder, run)).notChecked ? markedNotCheckedForWeb(value) : value];
		}));
		return { ...ticket, self_defined_data: Object.fromEntries(shown) };
	}

	/** Adds the type visual and the Work Log entries (newest first) to a getTicket answer. */
	async addTicketDetails(result: Record<string, unknown>): Promise<void> {
		// CI-244: each AI Agent card's settings as the card's panel and its run resolve them (the website only shows them)
		addAiAgentSettingsForWeb(result);
		// CI-336: the sound saved in the template is not in the answer; the page is told that there is one
		if (ttsFieldsOf(result).length) {
			this.ticketEngine ??= this.instantiationService.createInstance(TicketDataEngine);
			try {
				markTemplateSounds(result, await this.ticketEngine.getTicketDataForTool(String(result.workspace_id ?? ''), String(result.ticket_path ?? result.ticket_id ?? '')) as unknown as Record<string, unknown>);
			} catch { /* the page then says that there is no sound */ }
		}
		const wsUri = await this.workspaceUri(result.workspace_id);
		if (!wsUri) {
			return;
		}
		const type = typeof result.ticket_type === 'string' ? result.ticket_type : 'task';
		result.type_visual = AnyAgentWebDetails.visualOf(type, await this.typeVisuals(wsUri));
		// UI-116: a workflow (or Sub-Workflow) ticket has a canvas the website shows with getWorkflow
		result.has_workflow = type.toLowerCase() === 'workflow' || isSubWorkflowTicketType(type);
		const ticketPath = typeof result.ticket_path === 'string' ? result.ticket_path : '';
		if (!ticketPath || ticketPath.includes('..')) {
			return;
		}
		const folder = ticketPath === '/' ? wsUri : joinPath(wsUri, ...ticketPath.split('/').filter(Boolean));
		// UI-113: what the copy buttons copy: the folder on the computer ("Copy Path") and the ticket JSON of the tree's
		// "Copy Ticket Content (JSON)" (secrets masked, without the Voice Note recordings)
		result.folder_path = folder.fsPath;
		// CI-357: when each card's last run started and finished
		addCardRunTimesForWeb(result, (await readTicketLastRunRecord(this.fileService, folder))?.cards);
		// UI-211: the AI Agent cards whose runs can be listed (agent.runs)
		let runFiles: string[] = [];
		try {
			runFiles = ((await this.fileService.resolve(joinPath(folder, ...RUN_LOG_FOLDER))).children ?? []).map(c => c.name);
		} catch { /* no run files */ }
		result.ai_agent_runs = aiAgentCardsWithRuns(result, runFiles);
		try {
			const built = await EntityDetailEditor.buildTicketJsonAtUri(folder, String(result.ticket_id || ''), this.fileService, false);
			const copy = maskTicketJsonForWeb(built.json);
			if (copy.length <= MAX_COPY_CHARS) {
				result.ticket_json = copy;
			}
		} catch {
			// no copy button content: the website hides the button
		}
		// CI-163: the ticket summary (the website shows it read-only, collapsed, with Copy = the whole file)
		try {
			const summary = parseTicketSummary((await this.fileService.readFile(joinPath(folder, '.agents', TICKET_SUMMARY_FILE))).value.toString());
			if (summary) {
				const [body, whole] = [await this.oldRuns.workLog(folder, summary.body), await this.oldRuns.workLog(folder, summary.text)];
				result.summary = { body: maskSecretsInTextForWeb(body), text: maskSecretsInTextForWeb(whole), updated: summary.updated, covers_until: summary.coversUntil };
			}
		} catch {
			// no summary yet
		}
		for (const uri of [joinPath(folder, '.agents', 'worklog.md'), joinPath(folder, '.agents', 'work_log.md'), joinPath(folder, 'worklog.md'), joinPath(folder, 'work_log.md')]) {
			let text: string;
			try {
				text = (await this.fileService.readFile(uri)).value.toString();
			} catch {
				continue;
			}
			result.worklogs = await Promise.all(worklogEntriesNewestFirst(parseWorklogEntries(text)).slice(0, WORKLOG_MAX_ENTRIES)
				.map(async e => {
					// masked before it is cut, so a cut never leaves part of a token (CI-272: nor of a protected text)
					const body = maskSecretsInTextForWeb(await this.oldRuns.workLog(folder, e.body));
					return { header: maskSecretsInTextForWeb(formatWorklogHeadingForDisplay(e.header)), body: body.length > WORKLOG_MAX_BODY ? `${body.slice(0, WORKLOG_MAX_BODY)}…` : body };
				}));
			return;
		}
		result.worklogs = [];
	}
}
