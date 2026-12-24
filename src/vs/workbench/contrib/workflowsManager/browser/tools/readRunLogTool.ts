/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { isSubWorkflowTicketType } from '../../../customModules/common/subWorkflowType.js';
import { getSubWorkflowDefinitionUri } from '../../common/subWorkflowTicket.js';
import { ITicketRunActivityService, ticketRunKey } from '../../common/ticketRunActivity.js';
import { isRunInterrupted, ITicketRunRecord } from '../../common/ticketRunHistory.js';
import { IWorkflowExecutionService } from '../../common/workflowExecutionService.js';
import { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import { isRunFolderName, RUN_FOLDER_LOG_FILE_NAME, runFolderNameOf } from '../../common/workflowRunFolder.js';
import { isWorkflowTicketType } from '../../common/workflowTicketRun.js';
import {
	describeRunLogEntry, filterRunLogLines, findRunLogEntry, formatRunLogDateTime, IRunLogEntry, IRunLogLine, linesOfEngineRun, linesOfRunDetails, mergeRunLogEntries,
	pageRunLogLines, parseRunLogFile, parseRunLogLevel, RUN_LOG_DEFAULT_LIMIT, RUN_LOG_LINE_MAX_CHARS, RUN_LOG_LIST_DEFAULT_LIMIT, RUN_LOG_LIST_MAX_LIMIT, RUN_LOG_MAX_LIMIT,
	RUN_LOG_SOURCE_TEXT, runLogFileSectionOf, runLogNodeNames, RunLogSource
} from '../../common/runLogRead.js';
import { agentStatsOfLines, agentStatsOfRecord, formatRunLogStats, IRunAgentStats } from '../../common/runLogStats.js';
import { pickAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { AI_AGENT_NODE_RUNS_DIR } from '../../../aiAgent/common/aiAgentOutput.js';
import { parseTicketMdValues } from '../../../workspacesExplorer/common/ticketCustomValues.js';
import { parseTicketFieldReference } from '../../../workspacesExplorer/common/ticketFieldStore.js';

/*
 * CI-178 (ANYAG-0784): anyagent_read_run_log. Read-only: lists the runs of a ticket and reads the log lines of one run
 * (filtered and paged), from the same places the Execution Logs, the History tab and the Records view read them
 * (see common/runLogRead.ts).
 */

export const ReadRunLogToolId = 'anyagent_read_run_log';

/** The tool's description (always sent to the model: keep it short). */
export const READ_RUN_LOG_DESCRIPTION = 'Read-only. The runs and run logs of a ticket (workflow, Sub-Workflow or plain ticket): the same lines as its Execution Logs and run history. '
	+ 'mode "list": its runs, newest first: run, number, start / end, who ran it, result, failed step and error. '
	+ 'mode "read": the log lines of one run in order (time, level, node), also of a run still going; filter with level, node and contains; page with offset and limit. '
	+ 'A read starts with "stats": steps, calls, time, tokens, repeated calls. '
	+ 'The steps of an AI Agent card, also while it runs: the files .agents/ai_agent_runs/*.log.md of the ticket.';

const WORKSPACE_ID_DESCRIPTION = 'The workspace: its code (e.g. \'FNDJ1\'), root ticket ID, name or absolute folder path. Optional: left out, it is found from the ticket ID\'s prefix, else the current workspace is used.';

export interface IReadRunLogResolver {
	findWorkspaceUri(workspaceId?: string, ticketId?: string): Promise<URI | undefined>;
	resolveTicketPaths(workspaceUri: URI, ticketIdOrPath: string): Promise<{ readonly folderUri: URI; readonly ticketId: string; readonly ticketType: string } | undefined>;
}

export interface IReadRunLogDeps {
	readonly resolver: IReadRunLogResolver;
	readonly fileService: Pick<IFileService, 'exists' | 'readFile' | 'resolve'>;
	readonly runs: Pick<IWorkflowExecutionService, 'getRunsForWorkflow' | 'loadRunsForWorkflow' | 'getActiveSubWorkflowRun' | 'getLatestSubWorkflowRun'>;
	readonly history: Pick<ITicketRunActivityService, 'getHistory' | 'getTicketHistory' | 'getRunDetails' | 'isLive'>;
	readonly now?: () => number;
}

function ok(data: unknown, message: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify({ success: true, ...(data as object) }, undefined, 2) }], toolResultMessage: message };
}

function fail(error: string, extra?: Record<string, unknown>): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error, ...(extra ?? {}) }, undefined, 2) }], toolResultError: error, toolResultMessage: `Error: ${error}` };
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function intParam(raw: unknown, fallback: number, min: number, max: number): number {
	const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
	return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
}

export class ReadRunLogTool implements IToolImpl {

	constructor(private readonly deps: IReadRunLogDeps) { }

	getToolData(): IToolData {
		return {
			id: ReadRunLogToolId,
			toolReferenceName: 'readRunLog',
			displayName: localize('workflow.tool.readRunLog.displayName', "Read Run Log"),
			userDescription: localize('workflow.tool.readRunLog.userDescription', "List the runs of a ticket and read the log of one run (read-only)"),
			modelDescription: READ_RUN_LOG_DESCRIPTION,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.output,
			inputSchema: {
				type: 'object',
				properties: {
					ticket_id: { type: 'string', description: 'The ticket: its ID (e.g. \'DEMO-0005\') or Ticket Path.' },
					workspace_id: { type: 'string', description: WORKSPACE_ID_DESCRIPTION },
					mode: { type: 'string', enum: ['list', 'read'], description: 'list (default without run) or read (default with run).' },
					run: { type: 'string', description: 'read: the run id, run number or "latest" (default).' },
					level: { type: 'string', enum: ['error', 'warning'], description: 'read: only errors, or warnings and errors.' },
					node: { type: 'string', description: 'read: only lines of this node or card (id or title).' },
					contains: { type: 'string', description: 'read: only lines containing this text (any case).' },
					offset: { type: 'number', description: 'Where the page starts (0 = first).' },
					limit: { type: 'number', description: `Page size: lines (default ${RUN_LOG_DEFAULT_LIMIT}) or runs (default ${RUN_LOG_LIST_DEFAULT_LIMIT}).` }
				},
				required: ['ticket_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const tid = String(context.parameters?.ticket_id ?? '');
		return {
			invocationMessage: localize('workflow.tool.readRunLog.invoking', "Reading the run log of {0}...", tid),
			pastTenseMessage: localize('workflow.tool.readRunLog.done', "Read the run log of {0}", tid)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			return await this.run(invocation.parameters as Record<string, unknown> | undefined);
		} catch (err) {
			return fail(`The run log could not be read. Original error: ${errorText(err)}`);
		}
	}

	/** The tool's work (public for the unit tests). */
	async run(params: Record<string, unknown> | undefined): Promise<IToolResult> {
		const ticketRef = typeof params?.ticket_id === 'string' ? params.ticket_id.trim() : '';
		if (!ticketRef) {
			return fail('\'ticket_id\' is required: the ID or Ticket Path of the ticket whose runs you want.');
		}
		const workspaceId = typeof params?.workspace_id === 'string' && params.workspace_id.trim() ? params.workspace_id.trim() : undefined;
		const workspaceUri = await this.deps.resolver.findWorkspaceUri(workspaceId, ticketRef);
		if (!workspaceUri) {
			return fail(`Workspace '${workspaceId ?? ''}' was not found.`);
		}
		const paths = await this.deps.resolver.resolveTicketPaths(workspaceUri, ticketRef);
		if (!paths) {
			return fail(`Ticket '${ticketRef}' was not found in workspace '${workspaceId ?? workspaceUri.fsPath}'.`);
		}
		const modeRaw = typeof params?.mode === 'string' ? params.mode.trim().toLowerCase() : '';
		const runRef = params?.run === undefined || params?.run === null || String(params.run).trim() === '' ? undefined : String(params.run).trim();
		if (modeRaw && modeRaw !== 'list' && modeRaw !== 'read') {
			return fail(`Unknown mode '${String(params?.mode)}': use "list" (the runs) or "read" (the log lines of one run).`);
		}
		const mode = modeRaw || (runRef || params?.level || params?.node || params?.contains ? 'read' : 'list');
		const level = parseRunLogLevel(params?.level);
		if (level.error) {
			return fail(level.error);
		}

		const isSub = isSubWorkflowTicketType(paths.ticketType);
		const isWorkflow = !isSub && isWorkflowTicketType(paths.ticketType);
		const entries = await this.entriesOf(paths.folderUri, paths.ticketId, isWorkflow, isSub);
		const kindWord = isSub ? 'Sub-Workflow' : isWorkflow ? 'workflow' : 'ticket';
		if (entries.length === 0) {
			return fail(`${paths.ticketId} has no runs yet: the run history and its ${kindWord} have no run of it.`, { ticket: paths.ticketId });
		}

		if (mode === 'list') {
			const offset = intParam(params?.offset, 0, 0, Number.MAX_SAFE_INTEGER);
			const limit = intParam(params?.limit, RUN_LOG_LIST_DEFAULT_LIMIT, 1, RUN_LOG_LIST_MAX_LIMIT);
			const page = entries.slice(offset, offset + limit);
			const next = offset + page.length < entries.length ? offset + page.length : undefined;
			const message = `${entries.length} run${entries.length === 1 ? '' : 's'} of ${paths.ticketId}, newest first; showing ${page.length === 0 ? 'none' : `${offset + 1}-${offset + page.length}`}.${next !== undefined ? ` Next page: offset ${next}.` : ''} Read one with mode "read" and run.`;
			return ok({ ticket: paths.ticketId, total_runs: entries.length, offset, runs: page.map(describeRunLogEntry), ...(next !== undefined ? { next_offset: next } : {}), message }, `${entries.length} runs of ${paths.ticketId}`);
		}

		const entry = findRunLogEntry(entries, runRef);
		if (!entry) {
			const known = entries.slice(0, 10).map(e => `${e.runNumber !== undefined ? `#${e.runNumber} ` : ''}${e.run}`).join(', ');
			return fail(`${paths.ticketId} has no run '${runRef}'. Use a run id or number from mode "list", or "latest". Newest runs: ${known}.`, { ticket: paths.ticketId });
		}
		const got = await this.linesOf(entry, paths.folderUri, isSub);
		const offset = intParam(params?.offset, 0, 0, Number.MAX_SAFE_INTEGER);
		const limit = intParam(params?.limit, RUN_LOG_DEFAULT_LIMIT, 1, RUN_LOG_MAX_LIMIT);
		const node = typeof params?.node === 'string' && params.node.trim() ? params.node.trim() : undefined;
		const contains = typeof params?.contains === 'string' && params.contains.trim() ? params.contains.trim() : undefined;
		const filtered = level.level || node || contains;
		const matching = filterRunLogLines(got.lines, { level: level.level, node, contains });
		const page = pageRunLogLines(matching, offset, limit);
		const live = entry.engineRun ? ['running', 'paused', 'waiting_human'].includes(entry.engineRun.status) : entry.record ? (entry.record.outcome === 'running' || entry.record.outcome === 'waiting') && entry.status !== 'interrupted' : false;

		const notes: string[] = [];
		if (got.lines.length === 0) {
			notes.push(got.emptyNote ?? 'This run has no log lines.');
		} else if (page.lines.length === 0) {
			notes.push(page.matching === 0 ? `No line matches the filter (${got.lines.length} lines in all).` : `Offset ${offset} is past the end: ${page.matching} ${filtered ? 'matching ' : ''}lines.`);
		} else {
			notes.push(`Lines ${page.offset + 1}-${page.offset + page.lines.length} of ${page.matching}${filtered ? ` matching lines (${got.lines.length} lines in all)` : ''}; the number before each line is its place in the whole log.`);
		}
		if (page.nextOffset !== undefined) {
			notes.push(`More lines: call again with offset ${page.nextOffset}${page.stoppedAtCharCap ? ' (this page stopped early to stay short)' : ''}.`);
		}
		if (page.shortenedLines > 0) {
			notes.push(`${page.shortenedLines} long line${page.shortenedLines === 1 ? ' was' : 's were'} shortened to ${RUN_LOG_LINE_MAX_CHARS} characters (marked "[line shortened: N more characters]"); filter with contains to find a part of it.`);
		}
		if (node && page.matching === 0) {
			const names = runLogNodeNames(got.lines);
			if (names.length > 0) {
				notes.push(`The nodes in this log: ${names.slice(0, 30).join(', ')}.`);
			}
		}
		if (live) {
			notes.push('The run is still going: these are the lines so far; read again later for more.');
		}
		if (got.note) {
			notes.push(got.note);
		}
		const message = notes.join(' ');
		// CI-215 (ANYAG-0926): the numbers of the run first (steps, calls, time, tokens, cost, repeated calls)
		const now = (this.deps.now ?? Date.now)();
		let stats: string | undefined;
		try {
			const durationMs = entry.startedAt !== undefined ? Math.max(0, (entry.endedAt ?? (live ? now : entry.startedAt)) - entry.startedAt) : undefined;
			stats = formatRunLogStats({ ...(durationMs ? { durationMs } : {}), agents: await this.agentStatsOf(entry, paths.folderUri, got.lines, live ? now : undefined) });
		} catch {
			stats = undefined;
		}
		return ok({
			...(stats ? { stats } : {}),
			ticket: paths.ticketId,
			...describeRunLogEntry(entry),
			...(live ? { still_running: true } : {}),
			source: RUN_LOG_SOURCE_TEXT[got.source],
			total_lines: got.lines.length,
			...(filtered ? { matching_lines: page.matching } : {}),
			offset: page.offset,
			lines: page.lines,
			...(page.nextOffset !== undefined ? { next_offset: page.nextOffset } : {}),
			...(page.shortenedLines > 0 ? { shortened_lines: page.shortenedLines } : {}),
			message
		}, `Read ${page.lines.length} log lines of ${paths.ticketId} run ${entry.runNumber !== undefined ? `#${entry.runNumber}` : entry.run}`);
	}

	/**
	 * CI-215: the AI Agent runs of a run: the records that ended within the run (the card records on the ticket, the
	 * full records of workflow nodes), else the AI Agent steps of its run history details, else its log lines.
	 */
	private async agentStatsOf(entry: IRunLogEntry, folder: URI, lines: readonly IRunLogLine[], liveNow: number | undefined): Promise<IRunAgentStats[]> {
		const from = (entry.startedAt ?? 0) - 5000;
		const to = (entry.endedAt ?? liveNow ?? entry.startedAt ?? 0) + 120_000;
		const inRun = (rec: { lastExecuted: string }) => {
			const t = Date.parse(rec.lastExecuted);
			return entry.startedAt !== undefined && Number.isFinite(t) && t >= from && t <= to;
		};
		const records: IRunAgentStats[] = [];
		const readText = async (uri: URI) => {
			try {
				return (await this.deps.fileService.readFile(uri)).value.toString();
			} catch {
				return undefined;
			}
		};
		const ticketMd = await readText(URI.joinPath(folder, '.agents', 'ticket.md'));
		if (ticketMd) {
			for (const raw of Object.values(parseTicketMdValues(ticketMd).custom)) {
				const ref = parseTicketFieldReference(raw);
				const value = ref ? await readText(URI.joinPath(folder, ref.path)) : raw;
				if (!value || !value.includes('"stopReason"')) {
					continue;
				}
				const rec = pickAiAgentRunRecord(value);
				if (rec && inRun(rec)) {
					records.push(agentStatsOfRecord(rec));
				}
			}
		}
		if (entry.engineRun) {
			try {
				const dir = await this.deps.fileService.resolve(URI.joinPath(folder, '.agents', AI_AGENT_NODE_RUNS_DIR));
				for (const c of (dir.children ?? []).filter(x => !x.isDirectory && x.name.endsWith('.json'))) {
					const rec = pickAiAgentRunRecord(await readText(c.resource));
					if (rec && inRun(rec)) {
						records.push(agentStatsOfRecord(rec));
					}
				}
			} catch {
				// no node records
			}
		}
		if (records.length) {
			return records;
		}
		if (entry.record) {
			let details;
			try {
				details = await this.deps.history.getRunDetails(entry.record.id, entry.record.ticketPath);
			} catch {
				details = undefined;
			}
			const agents = (details?.steps ?? []).filter(st => st.agent).map(st => ({
				steps: st.agent!.steps,
				toolCalls: st.agent!.tools.reduce((t, x) => t + Number(/ [x\u00d7](\d+)$/.exec(x)?.[1] ?? 1), 0),
				...(typeof st.durationMs === 'number' ? { durationMs: st.durationMs } : {}),
				calls: []
			}));
			if (agents.length) {
				return agents;
			}
		}
		const fromLines = agentStatsOfLines(lines);
		return fromLines ? [fromLines] : [];
	}

	private async entriesOf(folder: URI, ticketId: string, isWorkflow: boolean, isSub: boolean): Promise<IRunLogEntry[]> {
		let engineRuns: IWorkflowExecutionRun[] = [];
		let runFolders: string[] = [];
		if (isWorkflow) {
			const key = folder.toString();
			engineRuns = this.deps.runs.getRunsForWorkflow(key);
			if (engineRuns.length === 0) {
				try {
					engineRuns = await this.deps.runs.loadRunsForWorkflow(key);
				} catch {
					engineRuns = []; // no saved runs
				}
			}
			engineRuns = engineRuns.filter(r => r && !r.isSubWorkflowRun);
			try {
				const stat = await this.deps.fileService.resolve(folder);
				runFolders = (stat.children ?? []).filter(c => c.isDirectory && isRunFolderName(c.name)).map(c => c.resource.toString());
			} catch {
				runFolders = [];
			}
		} else if (isSub) {
			const sub = this.deps.runs.getActiveSubWorkflowRun(ticketId) ?? this.deps.runs.getLatestSubWorkflowRun(ticketId);
			engineRuns = sub ? [sub] : [];
		}
		const key = ticketRunKey(folder.toString());
		let records: ITicketRunRecord[] = [];
		try {
			records = (await this.deps.history.getTicketHistory(key)).filter(r => ticketRunKey(r.ticketPath) === key);
		} catch {
			records = [];
		}
		const now = (this.deps.now ?? Date.now)();
		return mergeRunLogEntries({ engineRuns, records, runFolders, isInterrupted: r => isRunInterrupted(r, rec => this.deps.history.isLive(rec.id), now) });
	}

	private async canvasNodes(folder: URI, isSub: boolean): Promise<Map<string, string>> {
		const map = new Map<string, string>();
		const file = isSub ? getSubWorkflowDefinitionUri(folder) : URI.joinPath(folder, '.agents', 'workflow_flowchart.json');
		try {
			const raw = JSON.parse((await this.deps.fileService.readFile(file)).value.toString()) as { nodes?: unknown };
			for (const n of Array.isArray(raw?.nodes) ? raw.nodes : []) {
				const node = n as { id?: unknown; label?: unknown };
				if (typeof node?.id === 'string') {
					map.set(node.id, typeof node.label === 'string' && node.label ? node.label : node.id);
				}
			}
		} catch {
			// no canvas: node ids stay as they are
		}
		return map;
	}

	private async readRunLogFile(folderUri: string): Promise<string | undefined> {
		try {
			const file = URI.joinPath(URI.parse(folderUri), RUN_FOLDER_LOG_FILE_NAME);
			if (!await this.deps.fileService.exists(file)) {
				return undefined;
			}
			return (await this.deps.fileService.readFile(file)).value.toString();
		} catch {
			return undefined;
		}
	}

	private async linesOf(entry: IRunLogEntry, folder: URI, isSub: boolean): Promise<{ lines: IRunLogLine[]; source: RunLogSource; note?: string; emptyNote?: string }> {
		const nodes = await this.canvasNodes(folder, isSub);
		const labels = [...nodes.values()];
		if (entry.engineRun) {
			const run = entry.engineRun;
			const lines = linesOfEngineRun(run, nodes);
			const ended = !['running', 'paused', 'waiting_human'].includes(run.status);
			if (ended && run.runFolderUri) {
				// the saved copy of a run keeps its last 500 lines; run-log.txt has every line
				const text = await this.readRunLogFile(run.runFolderUri);
				const section = text ? runLogFileSectionOf(parseRunLogFile(text, labels), run.startedAt) : undefined;
				if (section && section.lines.length > lines.length) {
					return { lines: section.lines, source: 'run_log_file', note: `The saved run keeps only its last ${lines.length} lines, so these lines come from ${runFolderNameOf(run.runFolderUri)}/${RUN_FOLDER_LOG_FILE_NAME}.` };
				}
			}
			if (lines.length === 0 && run.isSubWorkflowRun) {
				return { lines, source: 'execution_logs', emptyNote: `This Sub-Workflow run keeps no lines of its own: they are in the log of the run that called it${run.callerNodeLabel ? ` (node '${run.callerNodeLabel}')` : ''}.` };
			}
			return { lines, source: 'execution_logs' };
		}
		if (entry.runFolder) {
			const text = await this.readRunLogFile(entry.runFolder);
			if (text) {
				const sections = parseRunLogFile(text, labels);
				const section = entry.orphanFolder ? undefined : runLogFileSectionOf(sections, entry.startedAt);
				if (section) {
					return { lines: section.lines, source: 'run_log_file' };
				}
				if (entry.orphanFolder) {
					const all: IRunLogLine[] = [];
					sections.forEach((s, i) => {
						if (sections.length > 1) {
							all.push({ level: 'info', message: `----- ${i === 0 ? 'Run' : 'Continued run'}${s.startedText ? ` started ${s.startedText}` : ''}${s.status ? `, ${s.status}` : ''} -----` });
						}
						all.push(...s.lines);
					});
					return { lines: all, source: 'run_log_file' };
				}
			}
		}
		if (entry.record) {
			let details;
			try {
				details = await this.deps.history.getRunDetails(entry.record.id, entry.record.ticketPath);
			} catch {
				details = undefined;
			}
			return { lines: linesOfRunDetails(entry.record, details), source: 'run_history_steps' };
		}
		return { lines: [], source: 'run_log_file', emptyNote: `No log was found for this run${entry.startedAt !== undefined ? ` (started ${formatRunLogDateTime(entry.startedAt)})` : ''}.` };
	}
}
